"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Clock,
  FileSearch,
  Phone,
  PhoneCall,
  PhoneMissed,
  Radio,
  RefreshCw,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from "recharts";
import { METRIC_DEFINITIONS } from "@/packages/contracts/pbx";
import type { OverviewCallMetrics } from "@/server/calls";
import { formatDateTimeInTz } from "@/lib/utils";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  InfoTooltip,
  StatCard,
  TableContainer,
  type StatusTone,
} from "@/components/ui/primitives";
import { usePbxStream, type LivePbxViewState } from "./use-pbx-stream";

function dispositionTone(disp: string): StatusTone {
  switch (disp) {
    case "ANSWERED":
      return "ok";
    case "VOICEMAIL":
      return "accent";
    case "MISSED":
    case "ABANDONED":
      return "warn";
    case "FAILED":
      return "err";
    default:
      return "neutral";
  }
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

export function OverviewDashboard({
  companyName,
  displayName,
  roleLabel,
  timezone,
  initialLive,
  initialMetrics,
  recentAudit,
  canReadAudit,
}: {
  companyName: string;
  displayName: string;
  roleLabel: string;
  timezone: string;
  initialLive: LivePbxViewState;
  initialMetrics: OverviewCallMetrics;
  recentAudit: Array<{
    id: string;
    action: string;
    actorEmail: string | null;
    result: string;
    createdAt: string;
  }>;
  canReadAudit: boolean;
}) {
  const [metrics, setMetrics] = useState<OverviewCallMetrics>(initialMetrics);
  const [refreshing, setRefreshing] = useState(false);

  const refreshMetrics = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await fetch("/api/v1/overview", { cache: "no-store" });
      if (!res.ok) return;
      const body = (await res.json()) as {
        ok?: boolean;
        data?: { metrics: OverviewCallMetrics };
      };
      if (body.ok && body.data?.metrics) {
        setMetrics(body.data.metrics);
      }
    } finally {
      setRefreshing(false);
    }
  }, []);

  const live = usePbxStream(initialLive, {
    onCallEnded: () => {
      void refreshMetrics();
    },
  });

  const registeredCount = live.endpoints.filter(
    (e) => e.state !== "unregistered" && e.state !== "offline",
  ).length;
  const isDisconnected = !live.agentReachable || live.amiStatus !== "connected" || live.stale;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">
            Platform Overview
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            {companyName} · Signed in as{" "}
            <span className="font-medium text-ink">{displayName}</span> ({roleLabel})
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={isDisconnected ? "warn" : "ok"} dot>
            {!live.agentReachable
              ? "PBX Agent Offline"
              : live.amiStatus === "connected" && !live.stale
                ? "Realtime Connected"
                : `AMI ${live.amiStatus}`}
          </Badge>
          <span className="inline-flex items-center gap-1.5 text-xs text-ink-muted">
            <Clock className="h-3.5 w-3.5" />
            {formatDateTimeInTz(live.lastSyncAt, timezone)} ({timezone})
          </span>
          <Button variant="outline" size="sm" onClick={refreshMetrics} disabled={refreshing}>
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Sync
          </Button>
        </div>
      </div>

      {/* Explicit Disconnected / Stale Banner */}
      {isDisconnected ? (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-900 sm:flex-row sm:items-center sm:justify-between dark:text-amber-200"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div>
              <p className="font-medium">
                {!live.agentReachable
                  ? "Realtime PBX agent is disconnected — live presence and active call state may be stale."
                  : `Asterisk AMI connection is ${live.amiStatus} — live view will resnapshot automatically on reconnect.`}
              </p>
              {live.lastError ? (
                <p className="mt-0.5 opacity-85">Last detail: {live.lastError}</p>
              ) : null}
            </div>
          </div>
          <Link
            href="/health"
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-amber-500/30 bg-card px-3 text-xs font-medium text-ink hover:bg-hover"
          >
            Inspect Health
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      ) : null}

      {/* Real KPI Row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Active Linked Calls"
          value={live.liveCalls.length}
          subtext={
            live.liveCalls.length === 0
              ? "No active calls in progress"
              : `${live.liveCalls.filter((c) => c.state === "up").length} connected, ${live.liveCalls.filter((c) => c.state !== "up").length} ringing`
          }
          icon={<Radio className="h-4 w-4" />}
          badge={
            <Link href="/calls/live">
              <Badge tone={live.liveCalls.length > 0 ? "ok" : "neutral"} dot>
                {live.liveCalls.length > 0 ? "Live" : "Idle"}
              </Badge>
            </Link>
          }
        />

        <StatCard
          label="Registered Endpoints"
          value={`${registeredCount} / ${live.endpoints.length}`}
          subtext="PJSIP endpoints reachable on Asterisk"
          icon={<Phone className="h-4 w-4" />}
          badge={
            <Badge tone={registeredCount > 0 ? "available" : "unregistered"} dot>
              PJSIP
            </Badge>
          }
        />

        <StatCard
          label="Answered Calls (Linked)"
          value={metrics.answeredCount}
          subtext={`${metrics.totalLinkedCalls} total linked calls · avg ${metrics.avgDurationSeconds}s`}
          icon={<PhoneCall className="h-4 w-4" />}
          badge={<InfoTooltip text={METRIC_DEFINITIONS.answered} />}
        />

        <StatCard
          label="Missed / Voicemail / Aband."
          value={metrics.missedCount + metrics.voicemailCount + metrics.abandonedCount}
          subtext={`${metrics.voicemailCount} voicemail · ${metrics.missedCount} missed · ${metrics.abandonedCount} abandoned`}
          icon={<PhoneMissed className="h-4 w-4" />}
          badge={<InfoTooltip text={METRIC_DEFINITIONS.linkedCalls} />}
        />
      </div>

      {/* Main Content Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Left 2 cols: Disposition Chart + Recent Linked Calls */}
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader>
              <div>
                <CardTitle>Reconciled Call Outcomes (Linked Calls)</CardTitle>
                <CardDescription>
                  Counted once per LinkedID from durable Asterisk ODBC CDR/CEL records —{" "}
                  {metrics.internalCount} internal, {metrics.inboundCount} inbound,{" "}
                  {metrics.outboundCount} outbound.
                </CardDescription>
              </div>
              <Link
                href="/calls"
                className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
              >
                Full history
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </CardHeader>
            <CardContent>
              {metrics.totalLinkedCalls === 0 ? (
                <EmptyState
                  icon={<Activity className="h-5 w-5" />}
                  title="No reconciled calls yet"
                  description="Place a local SIP call between extensions 101 and 102. Reconciled linked-call analytics appear here automatically once CDR/CEL records arrive."
                />
              ) : (
                <div className="h-56 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={metrics.dispositionBreakdown}
                      margin={{ top: 8, right: 8, left: -18, bottom: 0 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--border-hairline)" />
                      <XAxis
                        dataKey="disposition"
                        tick={{ fontSize: 11, fill: "var(--ink-secondary)" }}
                        axisLine={{ stroke: "var(--border-hairline)" }}
                        tickLine={false}
                      />
                      <YAxis
                        allowDecimals={false}
                        tick={{ fontSize: 11, fill: "var(--ink-secondary)" }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <RechartsTooltip
                        cursor={{ fill: "var(--surface-hover)" }}
                        contentStyle={{
                          backgroundColor: "var(--surface-card)",
                          borderColor: "var(--border-hairline)",
                          borderRadius: 6,
                          fontSize: 12,
                          color: "var(--ink-primary)",
                        }}
                      />
                      <Bar dataKey="count" fill="var(--accent)" radius={[4, 4, 0, 0]} maxBarSize={44} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div>
                <CardTitle>Recent Linked Calls</CardTitle>
                <CardDescription>
                  Multi-leg calls are collapsed into one session row with leg count preserved.
                </CardDescription>
              </div>
              <Link
                href="/calls"
                className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
              >
                Explore calls
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </CardHeader>
            <div className="p-0">
              {metrics.recentCalls.length === 0 ? (
                <div className="p-5">
                  <EmptyState
                    icon={<PhoneCall className="h-5 w-5" />}
                    title="No call history recorded"
                    description="Completed calls reconciled from Asterisk ODBC will appear here."
                  />
                </div>
              ) : (
                <TableContainer className="rounded-none border-0">
                  <table className="w-full min-w-[600px] text-left text-xs">
                    <thead className="border-b border-border bg-subtle/60 text-ink-secondary">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">Caller → Callee</th>
                        <th className="px-4 py-2.5 font-medium">Direction</th>
                        <th className="px-4 py-2.5 font-medium">Outcome</th>
                        <th className="px-4 py-2.5 font-medium">Legs</th>
                        <th className="px-4 py-2.5 font-medium">Duration</th>
                        <th className="px-4 py-2.5 font-medium">Started ({timezone})</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {metrics.recentCalls.map((call) => (
                        <tr key={call.id} className="hover:bg-hover/60">
                          <td className="px-4 py-2.5 font-mono text-[11px] text-ink">
                            {call.callerNumber} → {call.calleeNumber}
                          </td>
                          <td className="px-4 py-2.5 text-ink-secondary">{call.direction}</td>
                          <td className="px-4 py-2.5">
                            <Badge tone={dispositionTone(call.disposition)} dot>
                              {call.disposition}
                            </Badge>
                          </td>
                          <td className="px-4 py-2.5 font-mono text-[11px] text-ink-muted">
                            {call.legCount}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-[11px] text-ink-secondary tabular-nums">
                            {call.durationSeconds}s ({call.billableSeconds}s bill)
                          </td>
                          <td className="px-4 py-2.5 font-mono text-[11px] text-ink-muted whitespace-nowrap">
                            {formatDateTimeInTz(call.startedAt, timezone)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableContainer>
              )}
            </div>
          </Card>
        </div>

        {/* Right Col: Live Endpoints + Recent Audit */}
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <div>
                <CardTitle>Live Endpoint Presence</CardTitle>
                <CardDescription>Real-time Asterisk PJSIP registration state</CardDescription>
              </div>
              <Link
                href="/calls/live"
                className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
              >
                Live monitor
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </CardHeader>
            <CardContent>
              {live.endpoints.length === 0 ? (
                <EmptyState
                  icon={<Phone className="h-5 w-5" />}
                  title="No endpoints reported"
                  description={
                    live.agentReachable
                      ? "No PJSIP endpoints are currently visible for your scope."
                      : "Start the persistent PBX agent (`npm run agent:dev`) to stream live endpoint presence."
                  }
                />
              ) : (
                <div className="space-y-2.5">
                  {live.endpoints.map((ep) => (
                    <div
                      key={ep.endpoint}
                      className="flex items-center justify-between gap-2 rounded-md border border-border bg-canvas px-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-ink">
                            Ext {ep.endpoint}
                          </span>
                          {ep.rttMs !== null ? (
                            <span className="font-mono text-[10px] text-ink-muted">
                              {ep.rttMs} ms
                            </span>
                          ) : null}
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-ink-muted">
                          {ep.contactStatus ?? ep.deviceState}
                        </p>
                      </div>
                      <Badge tone={presenceTone(ep.state)} dot>
                        {ep.state}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {canReadAudit ? (
            <Card>
              <CardHeader>
                <div>
                  <CardTitle>Recent Audit Events</CardTitle>
                  <CardDescription>Latest security &amp; config trail</CardDescription>
                </div>
                <Link
                  href="/audit"
                  className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
                >
                  All logs
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </CardHeader>
              <CardContent className="space-y-2.5">
                {recentAudit.length === 0 ? (
                  <EmptyState
                    icon={<FileSearch className="h-5 w-5" />}
                    title="No audit entries"
                    description="Audit records will appear here automatically."
                  />
                ) : (
                  recentAudit.map((row) => (
                    <div
                      key={row.id}
                      className="flex items-start justify-between gap-2 border-b border-border pb-2.5 last:border-b-0 last:pb-0"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-mono text-[11px] font-medium text-ink">
                          {row.action}
                        </p>
                        <p className="truncate text-[11px] text-ink-muted">
                          {row.actorEmail ?? "system"} ·{" "}
                          {formatDateTimeInTz(row.createdAt, timezone)}
                        </p>
                      </div>
                      <Badge
                        tone={
                          row.result === "SUCCESS"
                            ? "ok"
                            : row.result === "DENIED"
                              ? "warn"
                              : "err"
                        }
                      >
                        {row.result}
                      </Badge>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
