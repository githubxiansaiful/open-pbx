"use client";

import { useState } from "react";
import { BarChart3, Download, PhoneCall, RefreshCw, Timer, Voicemail } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { CallReportSummary } from "@/lib/reporting-engine";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  Select,
  StatCard,
  TableContainer,
} from "@/components/ui/primitives";

function formatSeconds(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s}s`;
}

export function ReportsView({
  initialSummary,
  timezone,
  canReadAll,
}: {
  initialSummary: CallReportSummary;
  timezone: string;
  canReadAll: boolean;
}) {
  const [summary, setSummary] = useState<CallReportSummary>(initialSummary);
  const [days, setDays] = useState("30");
  const [direction, setDirection] = useState("ALL");
  const [loading, setLoading] = useState(false);

  const buildQuery = (d: string, dir: string, format?: "csv") => {
    const params = new URLSearchParams({ days: d });
    if (dir !== "ALL") params.set("direction", dir);
    if (format) params.set("format", format);
    return `/api/v1/reports/calls?${params.toString()}`;
  };

  const refreshReport = async (nextDays = days, nextDir = direction) => {
    setLoading(true);
    try {
      const res = await fetch(buildQuery(nextDays, nextDir), { cache: "no-store" });
      const body = (await res.json()) as {
        ok?: boolean;
        data?: { summary: CallReportSummary };
      };
      if (body.ok && body.data) setSummary(body.data.summary);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Call Reports & Analytics</h1>
          <p className="mt-0.5 text-sm text-ink-secondary">
            Accurate linked-call metrics reconciled from Asterisk ODBC CDR/CEL ({timezone}).
            {!canReadAll ? " Scoped to your assigned extension." : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label="Date range"
            value={days}
            onChange={(e) => {
              setDays(e.target.value);
              void refreshReport(e.target.value, direction);
            }}
            className="h-8 w-32 text-xs"
          >
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
          </Select>
          <Select
            aria-label="Direction filter"
            value={direction}
            onChange={(e) => {
              setDirection(e.target.value);
              void refreshReport(days, e.target.value);
            }}
            className="h-8 w-36 text-xs"
          >
            <option value="ALL">All Directions</option>
            <option value="INTERNAL">Internal</option>
            <option value="INBOUND">Inbound</option>
            <option value="OUTBOUND">Outbound</option>
          </Select>
          <Button
            variant="outline"
            size="sm"
            onClick={() => refreshReport()}
            disabled={loading}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <a href={buildQuery(days, direction, "csv")}>
            <Button size="sm">
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </Button>
          </a>
        </div>
      </div>

      {/* KPI Row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Total Linked Calls"
          value={summary.totalCalls}
          subtext={`Internal ${summary.byDirection.INTERNAL} · In ${summary.byDirection.INBOUND} · Out ${summary.byDirection.OUTBOUND}`}
          icon={<PhoneCall className="h-4 w-4" />}
        />
        <StatCard
          label="Answer Rate"
          value={`${summary.answerRatePct}%`}
          subtext={`${summary.answeredCalls} answered of ${summary.totalCalls} linked sessions`}
          icon={<BarChart3 className="h-4 w-4" />}
          badge={<Badge tone={summary.answerRatePct >= 50 ? "ok" : "warn"}>Reconciled</Badge>}
        />
        <StatCard
          label="Average Talk Time"
          value={formatSeconds(summary.avgTalkSeconds)}
          subtext={`Total billable ${formatSeconds(summary.totalBillableSeconds)}`}
          icon={<Timer className="h-4 w-4" />}
        />
        <StatCard
          label="Voicemail & Missed"
          value={summary.voicemailCalls + summary.missedCalls + summary.abandonedCalls}
          subtext={`VM ${summary.voicemailCalls} · Missed ${summary.missedCalls} · Abandoned ${summary.abandonedCalls}`}
          icon={<Voicemail className="h-4 w-4" />}
        />
      </div>

      {/* Daily Trend Chart */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Daily Linked-Call Volume ({timezone})</CardTitle>
            <p className="mt-0.5 text-xs text-ink-secondary">
              Multi-leg calls are deduplicated by Asterisk linkedid so call outcomes are never inflated.
            </p>
          </div>
        </CardHeader>
        <CardContent>
          {summary.dailyTrend.length === 0 ? (
            <EmptyState
              icon={<BarChart3 className="h-5 w-5" />}
              title="No calls in selected window"
              description="Place local or routed calls to populate reconciled CDR/CEL analytics."
            />
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={summary.dailyTrend}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Bar dataKey="answered" stackId="a" name="Answered" fill="#10b981" />
                  <Bar dataKey="voicemail" stackId="a" name="Voicemail" fill="#3b82f6" />
                  <Bar dataKey="missed" stackId="a" name="Missed" fill="#f59e0b" />
                  <Bar dataKey="failed" stackId="a" name="Failed/Blocked" fill="#ef4444" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Extension Breakdown Table */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Per-Extension Activity Breakdown</CardTitle>
            <p className="mt-0.5 text-xs text-ink-secondary">
              Calls placed, received, answered, and total billable talk time per extension.
            </p>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {summary.byExtension.length === 0 ? (
            <div className="p-5 text-xs text-ink-muted">No extension activity recorded in this window.</div>
          ) : (
            <TableContainer className="border-0 rounded-none">
              <table className="w-full min-w-[560px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-border bg-subtle/60 text-xs uppercase tracking-wider text-ink-muted">
                    <th className="px-4 py-2.5 font-medium">Extension</th>
                    <th className="px-4 py-2.5 font-medium">Placed</th>
                    <th className="px-4 py-2.5 font-medium">Received</th>
                    <th className="px-4 py-2.5 font-medium">Answered</th>
                    <th className="px-4 py-2.5 font-medium">Missed / VM</th>
                    <th className="px-4 py-2.5 font-medium">Total Talk</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {summary.byExtension.map((row) => (
                    <tr key={row.extension} className="hover:bg-hover/60">
                      <td className="px-4 py-2.5 font-mono font-medium text-ink">
                        {row.extension}
                      </td>
                      <td className="px-4 py-2.5 tabular-nums text-ink-secondary">{row.placed}</td>
                      <td className="px-4 py-2.5 tabular-nums text-ink-secondary">
                        {row.received}
                      </td>
                      <td className="px-4 py-2.5 tabular-nums text-emerald-700 dark:text-emerald-400">
                        {row.answered}
                      </td>
                      <td className="px-4 py-2.5 tabular-nums text-amber-700 dark:text-amber-400">
                        {row.missedOrVoicemail}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-ink-secondary">
                        {formatSeconds(row.totalBillableSeconds)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableContainer>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
