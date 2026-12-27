"use client";

import { Fragment, useEffect, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Clock,
  Phone,
  Radio,
} from "lucide-react";
import { formatDateTimeInTz } from "@/lib/utils";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  TableContainer,
  type StatusTone,
} from "@/components/ui/primitives";
import { usePbxStream, type LivePbxViewState } from "./use-pbx-stream";

function callStateTone(state: string): StatusTone {
  if (state === "up") return "ok";
  if (state === "ringing") return "ringing";
  return "warn";
}

function presenceTone(state: string): StatusTone {
  switch (state) {
    case "available":
      return "available";
    case "ringing":
      return "ringing";
    case "busy":
      return "busy";
    case "offline":
      return "offline";
    default:
      return "unregistered";
  }
}

function formatElapsed(startedAtIso: string, nowMs: number): string {
  const start = new Date(startedAtIso).getTime();
  if (Number.isNaN(start)) return "00:00";
  const secs = Math.max(0, Math.floor((nowMs - start) / 1000));
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

export function LiveCallsView({
  initialLive,
  timezone,
}: {
  initialLive: LivePbxViewState;
  timezone: string;
}) {
  const live = usePbxStream(initialLive);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const isDisconnected = !live.agentReachable || live.amiStatus !== "connected" || live.stale;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Live Calls</h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Real-time linked call monitor streamed from Asterisk via the persistent PBX agent.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={isDisconnected ? "warn" : live.streamConnected ? "ok" : "neutral"} dot>
            {!live.agentReachable
              ? "Agent Offline"
              : live.amiStatus !== "connected"
                ? `AMI ${live.amiStatus}`
                : live.streamConnected
                  ? "SSE Stream Live"
                  : "Connecting…"}
          </Badge>
          <span className="inline-flex items-center gap-1.5 text-xs text-ink-muted">
            <Clock className="h-3.5 w-3.5" />
            {formatDateTimeInTz(live.lastSyncAt, timezone)} ({timezone})
          </span>
        </div>
      </div>

      {isDisconnected ? (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-900 dark:text-amber-200"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div>
            <p className="font-medium">
              Live telephony stream is currently disconnected or stale.
            </p>
            <p className="mt-0.5 opacity-85">
              {live.lastError ?? "Waiting for PBX agent and Asterisk AMI to reconnect and resnapshot."}
            </p>
          </div>
        </div>
      ) : null}

      {/* Active Calls Table */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Active Linked Calls ({live.liveCalls.length})</CardTitle>
            <CardDescription>
              Grouped by Asterisk LinkedID. Expand any row to inspect individual channel legs.
            </CardDescription>
          </div>
          <Badge tone={live.liveCalls.length > 0 ? "ok" : "neutral"} dot>
            Read-only (Phase 3)
          </Badge>
        </CardHeader>
        <div className="p-0">
          {live.liveCalls.length === 0 ? (
            <div className="p-5">
              <EmptyState
                icon={<Radio className="h-5 w-5" />}
                title="No active calls right now"
                description="When local SIP endpoints place calls, linked calls appear here immediately with live state and elapsed duration."
              />
            </div>
          ) : (
            <TableContainer className="rounded-none border-0">
              <table className="w-full min-w-[680px] text-left text-xs">
                <thead className="border-b border-border bg-subtle/60 text-ink-secondary">
                  <tr>
                    <th className="w-8 px-3 py-2.5" aria-label="Expand" />
                    <th className="px-4 py-2.5 font-medium">Caller</th>
                    <th className="px-4 py-2.5 font-medium">Destination</th>
                    <th className="px-4 py-2.5 font-medium">Direction</th>
                    <th className="px-4 py-2.5 font-medium">State</th>
                    <th className="px-4 py-2.5 font-medium">Duration</th>
                    <th className="px-4 py-2.5 font-medium">Legs</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {live.liveCalls.map((call) => {
                    const isOpen = Boolean(expanded[call.linkedId]);
                    return (
                      <Fragment key={call.linkedId}>
                        <tr className="hover:bg-hover/60">
                          <td className="px-3 py-2.5">
                            <button
                              type="button"
                              aria-label={`Toggle legs for call ${call.linkedId}`}
                              onClick={() =>
                                setExpanded((prev) => ({
                                  ...prev,
                                  [call.linkedId]: !prev[call.linkedId],
                                }))
                              }
                              className="rounded p-1 text-ink-muted hover:bg-hover hover:text-ink"
                            >
                              {isOpen ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </td>
                          <td className="px-4 py-2.5">
                            <span className="font-mono font-medium text-ink">
                              {call.callerNumber}
                            </span>
                            {call.callerName ? (
                              <span className="ml-1.5 text-ink-muted">{call.callerName}</span>
                            ) : null}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-ink">{call.calleeNumber}</td>
                          <td className="px-4 py-2.5 text-ink-secondary">{call.direction}</td>
                          <td className="px-4 py-2.5">
                            <Badge tone={callStateTone(call.state)} dot>
                              {call.state === "up"
                                ? "In Call"
                                : call.state === "ringing"
                                  ? "Ringing"
                                  : "Dialing"}
                            </Badge>
                          </td>
                          <td className="px-4 py-2.5 font-mono text-ink tabular-nums">
                            {formatElapsed(call.startedAt, nowMs)}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-ink-muted">
                            {call.legs.length}
                          </td>
                        </tr>
                        {isOpen ? (
                          <tr className="bg-subtle/40">
                            <td colSpan={7} className="px-6 py-3">
                              <p className="mb-2 font-mono text-[11px] text-ink-muted">
                                LinkedID: {call.linkedId}
                              </p>
                              <div className="space-y-1.5">
                                {call.legs.map((leg) => (
                                  <div
                                    key={leg.uniqueId}
                                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-card px-3 py-2 font-mono text-[11px]"
                                  >
                                    <span className="text-ink">{leg.channel}</span>
                                    <span className="text-ink-secondary">
                                      state={leg.state} · exten={leg.exten || "—"} · ctx=
                                      {leg.context || "—"}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </td>
                          </tr>
                        ) : null}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </TableContainer>
          )}
        </div>
      </Card>

      {/* Endpoint Registration Grid */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle>PJSIP Endpoint Presence ({live.endpoints.length})</CardTitle>
            <CardDescription>
              Live registration, contact reachability, and device state from Asterisk.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          {live.endpoints.length === 0 ? (
            <EmptyState
              icon={<Phone className="h-5 w-5" />}
              title="No endpoint snapshots available"
              description="Ensure services/pbx-agent is running and connected to Asterisk AMI."
            />
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {live.endpoints.map((ep) => (
                <div
                  key={ep.endpoint}
                  className="rounded-md border border-border bg-canvas p-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-sm font-semibold text-ink">
                      Extension {ep.endpoint}
                    </span>
                    <Badge tone={presenceTone(ep.state)} dot>
                      {ep.state}
                    </Badge>
                  </div>
                  <div className="mt-2.5 space-y-1 text-[11px] text-ink-secondary">
                    <div className="flex justify-between gap-2">
                      <span className="text-ink-muted">Device state</span>
                      <span className="font-mono">{ep.deviceState}</span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-ink-muted">Contact</span>
                      <span className="font-mono">{ep.contactStatus ?? "Unregistered"}</span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-ink-muted">Qualify RTT</span>
                      <span className="font-mono">
                        {ep.rttMs !== null ? `${ep.rttMs} ms` : "—"}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
