"use client";

import { useState } from "react";
import { Activity, Clock, Database, RefreshCw, Server } from "lucide-react";
import type { SystemHealthReport } from "@/server/health";
import { formatDateTimeInTz } from "@/lib/utils";
import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  ErrorState,
  StatCard,
  type StatusTone,
} from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";

function mapStatusTone(status: string): StatusTone {
  if (status === "healthy") return "ok";
  if (status === "degraded") return "warn";
  if (status === "offline") return "err";
  return "neutral";
}

function mapStatusLabel(status: string): string {
  if (status === "not_configured") return "Not Configured";
  return status.charAt(0).toUpperCase() + status.slice(1);
}

export function HealthView({
  initialReport,
  canRecordSnapshot,
}: {
  initialReport: SystemHealthReport;
  canRecordSnapshot: boolean;
}) {
  const { pushToast } = useToast();
  const [report, setReport] = useState<SystemHealthReport>(initialReport);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleRefresh = async () => {
    setRefreshing(true);
    setError(null);
    try {
      const url = canRecordSnapshot ? "/api/v1/health?record=true" : "/api/v1/health";
      const res = await fetch(url, { cache: "no-store" });
      const body = (await res.json()) as {
        ok?: boolean;
        data?: SystemHealthReport;
        error?: { message?: string };
      };
      if (!res.ok || !body.ok || !body.data) {
        throw new Error(body.error?.message ?? "Failed to refresh system health");
      }
      setReport(body.data);
      pushToast({
        variant: "success",
        title: "Health diagnostics refreshed",
        description: `Overall status: ${mapStatusLabel(body.data.overallStatus)}`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Health probe failed";
      setError(msg);
      pushToast({ variant: "error", title: "Health refresh failed", description: msg });
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">System Health</h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Live infrastructure diagnostics for PostgreSQL, Asterisk AMI, and management services.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Badge tone={mapStatusTone(report.overallStatus)} dot>
            Overall: {mapStatusLabel(report.overallStatus)}
          </Badge>
          <Button variant="outline" size="sm" onClick={handleRefresh} disabled={refreshing}>
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            {refreshing ? "Probing…" : "Refresh probes"}
          </Button>
        </div>
      </div>

      {error ? <ErrorState description={error} onRetry={handleRefresh} /> : null}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Last Probe"
          value={formatDateTimeInTz(report.checkedAt, report.timezone).split(", ").pop() ?? "Now"}
          subtext={`Timezone: ${report.timezone}`}
          icon={<Clock className="h-4 w-4" />}
        />
        <StatCard
          label="Active Sessions"
          value={report.platformSummary.activeSessions}
          subtext={`${report.platformSummary.totalUsers} registered operator(s)`}
          icon={<Activity className="h-4 w-4" />}
        />
        <StatCard
          label="Node.js Runtime"
          value={report.platformSummary.nodeVersion}
          subtext={`Uptime ${report.platformSummary.uptimeSeconds}s`}
          icon={<Server className="h-4 w-4" />}
        />
        <StatCard
          label="ODBC Telephony Rows"
          value={report.telephonyRecords ? report.telephonyRecords.cdrCount : "Restricted"}
          subtext={
            report.telephonyRecords
              ? `${report.telephonyRecords.celCount} CEL events stored`
              : "Detailed metrics require elevated role"
          }
          icon={<Database className="h-4 w-4" />}
        />
      </div>

      <Card>
        <CardHeader>
          <div>
            <CardTitle>Component Probes</CardTitle>
            <CardDescription>
              Measured live on demand. Unimplemented Phase 3 services are reported explicitly as
              not configured.
            </CardDescription>
          </div>
          <span className="font-mono text-[11px] text-ink-muted">
            UTC: {report.checkedAt}
          </span>
        </CardHeader>
        <div className="divide-y divide-border">
          {report.checks.map((item) => (
            <div
              key={item.component}
              className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-ink">{item.label}</span>
                  <span className="font-mono text-[11px] text-ink-muted">
                    ({item.component})
                  </span>
                </div>
                <p className="mt-1 text-xs text-ink-secondary">{item.summary}</p>
                {item.details ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {Object.entries(item.details).map(([k, v]) => (
                      <span
                        key={k}
                        className="rounded border border-border bg-subtle px-2 py-0.5 font-mono text-[11px] text-ink-secondary"
                      >
                        {k}: {String(v ?? "—")}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <span className="font-mono text-xs text-ink-muted tabular-nums">
                  {item.latencyMs !== null ? `${item.latencyMs} ms` : "—"}
                </span>
                <Badge tone={mapStatusTone(item.status)} dot>
                  {mapStatusLabel(item.status)}
                </Badge>
              </div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
