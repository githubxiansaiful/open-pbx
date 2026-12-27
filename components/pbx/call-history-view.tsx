"use client";

import { Fragment, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Download,
  PhoneCall,
  RefreshCw,
  Search,
} from "lucide-react";
import { METRIC_DEFINITIONS } from "@/packages/contracts/pbx";
import type { CallSessionDto } from "@/server/calls";
import { formatDateTimeInTz } from "@/lib/utils";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorState,
  Input,
  Select,
  TableContainer,
  type StatusTone,
} from "@/components/ui/primitives";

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

export function CallHistoryView({
  initialItems,
  initialNextCursor,
  timezone,
}: {
  initialItems: CallSessionDto[];
  initialNextCursor: string | null;
  timezone: string;
}) {
  const [items, setItems] = useState<CallSessionDto[]>(initialItems);
  const [nextCursor, setNextCursor] = useState<string | null>(initialNextCursor);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState("");
  const [disposition, setDisposition] = useState("");
  const [direction, setDirection] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const buildQueryString = (opts: { cursor?: string | null; format?: string } = {}) => {
    const params = new URLSearchParams({ limit: "25" });
    if (query.trim()) params.set("q", query.trim());
    if (disposition) params.set("disposition", disposition);
    if (direction) params.set("direction", direction);
    if (opts.cursor) params.set("cursor", opts.cursor);
    if (opts.format) params.set("format", opts.format);
    return params.toString();
  };

  const fetchCalls = async (opts: { append?: boolean; cursor?: string | null }) => {
    setLoading(true);
    setError(null);
    try {
      const qs = buildQueryString({ cursor: opts.append ? opts.cursor : null });
      const res = await fetch(`/api/v1/calls?${qs}`, { cache: "no-store" });
      const body = (await res.json()) as {
        ok?: boolean;
        data?: { items: CallSessionDto[]; nextCursor: string | null };
        error?: { message?: string };
      };
      if (!res.ok || !body.ok || !body.data) {
        throw new Error(body.error?.message ?? "Failed to load call history");
      }
      setItems((prev) => (opts.append ? [...prev, ...body.data!.items] : body.data!.items));
      setNextCursor(body.data.nextCursor);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load call history");
    } finally {
      setLoading(false);
    }
  };

  const csvHref = `/api/v1/calls?${buildQueryString({ format: "csv" })}`;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Call History</h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Durable linked-call sessions reconciled from Asterisk ODBC CDR &amp; CEL records.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={csvHref}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-xs font-medium text-ink hover:bg-hover"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </a>
          <Button
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={() => fetchCalls({ append: false })}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      {error ? (
        <ErrorState description={error} onRetry={() => fetchCalls({ append: false })} />
      ) : null}

      {/* Filter Form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void fetchCalls({ append: false });
        }}
        className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center"
      >
        <div className="relative flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-ink-muted" />
          <Input
            aria-label="Search call history"
            placeholder="Search extension, caller, or LinkedID…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="pl-9"
          />
        </div>
        <div className="w-full sm:w-40">
          <Select
            aria-label="Filter by disposition"
            value={disposition}
            onChange={(e) => setDisposition(e.target.value)}
          >
            <option value="">All outcomes</option>
            <option value="ANSWERED">Answered</option>
            <option value="VOICEMAIL">Voicemail</option>
            <option value="MISSED">Missed</option>
            <option value="ABANDONED">Abandoned</option>
            <option value="FAILED">Failed</option>
          </Select>
        </div>
        <div className="w-full sm:w-36">
          <Select
            aria-label="Filter by direction"
            value={direction}
            onChange={(e) => setDirection(e.target.value)}
          >
            <option value="">All directions</option>
            <option value="INTERNAL">Internal</option>
            <option value="INBOUND">Inbound</option>
            <option value="OUTBOUND">Outbound</option>
          </Select>
        </div>
        <Button type="submit" variant="secondary" size="md" disabled={loading}>
          Apply filters
        </Button>
      </form>

      {items.length === 0 ? (
        <EmptyState
          icon={<PhoneCall className="h-5 w-5" />}
          title="No reconciled calls found"
          description="No linked call records matched your filters. Place local lab calls and ensure services/pbx-agent is running to reconcile CDR/CEL rows."
        />
      ) : (
        <>
          <TableContainer>
            <table className="w-full min-w-[780px] text-left text-xs">
              <thead className="border-b border-border bg-subtle/60 text-ink-secondary">
                <tr>
                  <th className="w-8 px-3 py-3" aria-label="Expand legs" />
                  <th className="px-4 py-3 font-medium">Started ({timezone})</th>
                  <th className="px-4 py-3 font-medium">Caller</th>
                  <th className="px-4 py-3 font-medium">Destination</th>
                  <th className="px-4 py-3 font-medium">Direction</th>
                  <th className="px-4 py-3 font-medium">Outcome</th>
                  <th className="px-4 py-3 font-medium">Duration / Billsec</th>
                  <th className="px-4 py-3 font-medium">Legs</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {items.map((row) => {
                  const isOpen = Boolean(expanded[row.id]);
                  return (
                    <Fragment key={row.id}>
                      <tr className="hover:bg-hover/60">
                        <td className="px-3 py-3">
                          <button
                            type="button"
                            aria-label={`Toggle call legs for ${row.linkedId}`}
                            onClick={() =>
                              setExpanded((prev) => ({ ...prev, [row.id]: !prev[row.id] }))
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
                        <td className="px-4 py-3 font-mono text-[11px] text-ink-muted whitespace-nowrap">
                          {formatDateTimeInTz(row.startedAt, timezone)}
                        </td>
                        <td className="px-4 py-3">
                          <span className="font-mono font-medium text-ink">
                            {row.callerNumber}
                          </span>
                          {row.callerName ? (
                            <span className="ml-1.5 text-ink-muted">{row.callerName}</span>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 font-mono text-ink">{row.calleeNumber}</td>
                        <td className="px-4 py-3 text-ink-secondary">{row.direction}</td>
                        <td className="px-4 py-3">
                          <Badge tone={dispositionTone(row.disposition)} dot>
                            {row.disposition}
                          </Badge>
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] text-ink-secondary tabular-nums">
                          {row.durationSeconds}s / {row.billableSeconds}s
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] text-ink-muted">
                          {row.legCount}
                        </td>
                      </tr>
                      {isOpen ? (
                        <tr className="bg-subtle/40">
                          <td colSpan={8} className="px-6 py-3">
                            <p className="mb-2 font-mono text-[11px] text-ink-muted">
                              LinkedID: {row.linkedId} · Instance: {row.instanceId}
                            </p>
                            <div className="space-y-1.5">
                              {row.legs.map((leg) => (
                                <div
                                  key={leg.id}
                                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-card px-3 py-2 font-mono text-[11px]"
                                >
                                  <span className="text-ink">
                                    {leg.channel}
                                    {leg.dstChannel ? ` → ${leg.dstChannel}` : ""}
                                  </span>
                                  <span className="text-ink-secondary">
                                    app={leg.lastApp ?? "—"} · raw={leg.rawDisposition} · dur=
                                    {leg.durationSeconds}s · bill={leg.billableSeconds}s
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

          {nextCursor ? (
            <div className="flex justify-center">
              <Button
                variant="outline"
                size="sm"
                disabled={loading}
                onClick={() => fetchCalls({ append: true, cursor: nextCursor })}
              >
                {loading ? "Loading…" : "Load older calls"}
              </Button>
            </div>
          ) : null}
        </>
      )}

      {/* Explicit Metric Definitions */}
      <Card>
        <CardHeader>
          <CardTitle>Metric &amp; Disposition Definitions</CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <p className="font-medium text-ink">Linked Calls</p>
            <p className="mt-0.5 text-ink-secondary">{METRIC_DEFINITIONS.linkedCalls}</p>
          </div>
          <div>
            <p className="font-medium text-ink">Answered</p>
            <p className="mt-0.5 text-ink-secondary">{METRIC_DEFINITIONS.answered}</p>
          </div>
          <div>
            <p className="font-medium text-ink">Voicemail</p>
            <p className="mt-0.5 text-ink-secondary">{METRIC_DEFINITIONS.voicemail}</p>
          </div>
          <div>
            <p className="font-medium text-ink">Missed</p>
            <p className="mt-0.5 text-ink-secondary">{METRIC_DEFINITIONS.missed}</p>
          </div>
          <div>
            <p className="font-medium text-ink">Abandoned</p>
            <p className="mt-0.5 text-ink-secondary">{METRIC_DEFINITIONS.abandoned}</p>
          </div>
          <div>
            <p className="font-medium text-ink">Failed</p>
            <p className="mt-0.5 text-ink-secondary">{METRIC_DEFINITIONS.failed}</p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
