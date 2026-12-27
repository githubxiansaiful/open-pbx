"use client";

import { useState, type FormEvent } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  DatabaseBackup,
  HardDrive,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  ErrorState,
  Input,
  Label,
  StatCard,
  TableContainer,
} from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";

export interface OperationsSnapshotDto {
  policy: {
    storageQuotaMb: number;
    maxConcurrentOutbound: number;
    maxOutboundPerHour: number;
    blockInternationalDefault: boolean;
    retentionDays: number;
    version: number;
  };
  storage: {
    generatedConfigBytes: number;
    audioPromptsBytes: number;
    voicemailBytes: number;
    recordingsBytes: number;
    backupsBytes: number;
    totalBytes: number;
    quota: {
      usedBytes: number;
      quotaBytes: number;
      usedPct: number;
      status: "ok" | "warn" | "exceeded";
    };
  };
  metrics: {
    uptimeSeconds: number;
    memoryRssBytes: number;
    memoryHeapUsedBytes: number;
    dbUp: number;
    amiUp: number;
    activeCalls: number;
    registeredEndpoints: number;
    totalCallSessions: number;
    outboundCallsLastHour: number;
    storageUsedBytes: number;
    storageQuotaBytes: number;
    openAlertsCount: number;
  };
  alerts: Array<{
    id: string;
    code: string;
    severity: string;
    category: string;
    title: string;
    message: string;
    acknowledgedAt: string | null;
    acknowledgedBy: string | null;
    resolvedAt: string | null;
    createdAt: string;
  }>;
  backups: Array<{
    id: string;
    backupKey: string;
    status: string;
    encrypted: boolean;
    sizeBytes: number;
    sha256: string;
    restoreVerified: boolean;
    actorEmail: string | null;
    notes: string | null;
    createdAt: string;
  }>;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function OperationsView({
  initialData,
  canWrite,
}: {
  initialData: OperationsSnapshotDto;
  canWrite: boolean;
}) {
  const { pushToast } = useToast();
  const [data, setData] = useState<OperationsSnapshotDto>(initialData);
  const [refreshing, setRefreshing] = useState(false);

  // Guardrails form state
  const [storageQuotaMb, setStorageQuotaMb] = useState(String(initialData.policy.storageQuotaMb));
  const [maxConcurrentOutbound, setMaxConcurrentOutbound] = useState(
    String(initialData.policy.maxConcurrentOutbound),
  );
  const [maxOutboundPerHour, setMaxOutboundPerHour] = useState(
    String(initialData.policy.maxOutboundPerHour),
  );
  const [blockIntl, setBlockIntl] = useState(initialData.policy.blockInternationalDefault);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [policyError, setPolicyError] = useState<string | null>(null);

  // Backup creation state
  const [backupOpen, setBackupOpen] = useState(false);
  const [creatingBackup, setCreatingBackup] = useState(false);

  const reload = async () => {
    setRefreshing(true);
    try {
      const res = await fetch("/api/v1/operations", { cache: "no-store" });
      const body = (await res.json()) as { ok?: boolean; data?: OperationsSnapshotDto };
      if (body.ok && body.data) {
        setData(body.data);
        setStorageQuotaMb(String(body.data.policy.storageQuotaMb));
        setMaxConcurrentOutbound(String(body.data.policy.maxConcurrentOutbound));
        setMaxOutboundPerHour(String(body.data.policy.maxOutboundPerHour));
        setBlockIntl(body.data.policy.blockInternationalDefault);
      }
    } finally {
      setRefreshing(false);
    }
  };

  const handleSavePolicy = async (e: FormEvent) => {
    e.preventDefault();
    setPolicyError(null);
    setSavingPolicy(true);
    try {
      const res = await fetch("/api/v1/operations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storageQuotaMb: Number(storageQuotaMb),
          maxConcurrentOutbound: Number(maxConcurrentOutbound),
          maxOutboundPerHour: Number(maxOutboundPerHour),
          blockInternationalDefault: blockIntl,
          version: data.policy.version,
        }),
      });
      const body = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !body.ok) {
        throw new Error(body.error?.message ?? "Failed to update operational guardrails.");
      }
      pushToast({
        variant: "success",
        title: "Hardening & fraud policy saved",
        description: "Apply Asterisk config if you updated outbound concurrency or international guardrails.",
      });
      await reload();
    } catch (err) {
      setPolicyError(err instanceof Error ? err.message : "Could not save policy.");
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleCreateBackup = async () => {
    setCreatingBackup(true);
    try {
      const res = await fetch("/api/v1/backups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notes: "On-demand encrypted backup from Operations UI" }),
      });
      const body = (await res.json()) as {
        ok?: boolean;
        data?: { backupKey: string; sizeBytes: number };
        error?: { message?: string };
      };
      if (!res.ok || !body.ok || !body.data) {
        throw new Error(body.error?.message ?? "Backup failed.");
      }
      setBackupOpen(false);
      pushToast({
        variant: "success",
        title: `Encrypted backup ${body.data.backupKey} created`,
        description: `AES-256-GCM archive saved (${formatBytes(body.data.sizeBytes)}).`,
      });
      await reload();
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Backup failed",
        description: err instanceof Error ? err.message : "Backup error",
      });
    } finally {
      setCreatingBackup(false);
    }
  };

  const handleAckAlert = async (alertId: string) => {
    const res = await fetch(`/api/v1/alerts/${alertId}/ack`, { method: "POST" });
    if (res.ok) {
      pushToast({ variant: "success", title: "Alert acknowledged" });
      await reload();
    }
  };

  const openAlerts = data.alerts.filter((a) => !a.resolvedAt);

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">
            Operations & Hardening
          </h1>
          <p className="mt-0.5 text-sm text-ink-secondary">
            Encrypted backups, health alerts, storage quotas, toll-fraud guardrails, and live Prometheus metrics.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a href="/api/v1/metrics" target="_blank" rel="noreferrer">
            <Button variant="outline" size="sm">
              <Activity className="h-3.5 w-3.5" />
              Prometheus Metrics
            </Button>
          </a>
          <Button variant="outline" size="sm" onClick={reload} disabled={refreshing}>
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          {canWrite ? (
            <Button size="sm" onClick={() => setBackupOpen(true)}>
              <DatabaseBackup className="h-3.5 w-3.5" />
              Create Encrypted Backup
            </Button>
          ) : null}
        </div>
      </div>

      {/* Operational KPIs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Open Alerts"
          value={openAlerts.length}
          subtext={openAlerts.length === 0 ? "All health & fraud checks nominal" : "Requires operator review"}
          icon={<ShieldAlert className="h-4 w-4" />}
          badge={
            <Badge tone={openAlerts.length === 0 ? "ok" : "err"}>
              {openAlerts.length === 0 ? "Healthy" : "Action Needed"}
            </Badge>
          }
        />
        <StatCard
          label="Storage Used"
          value={`${data.storage.quota.usedPct}%`}
          subtext={`${formatBytes(data.storage.totalBytes)} of ${data.policy.storageQuotaMb} MB quota`}
          icon={<HardDrive className="h-4 w-4" />}
          badge={
            <Badge
              tone={
                data.storage.quota.status === "exceeded"
                  ? "err"
                  : data.storage.quota.status === "warn"
                    ? "warn"
                    : "ok"
              }
            >
              {data.storage.quota.status.toUpperCase()}
            </Badge>
          }
        />
        <StatCard
          label="Outbound Velocity (1h)"
          value={`${data.metrics.outboundCallsLastHour} / ${data.policy.maxOutboundPerHour}`}
          subtext={`Max concurrent cap: ${data.policy.maxConcurrentOutbound} · Intl ${data.policy.blockInternationalDefault ? "Blocked" : "Allowed"}`}
          icon={<ShieldCheck className="h-4 w-4" />}
        />
        <StatCard
          label="Web Process Memory"
          value={formatBytes(data.metrics.memoryRssBytes)}
          subtext={`Heap ${formatBytes(data.metrics.memoryHeapUsedBytes)} · Uptime ${Math.floor(data.metrics.uptimeSeconds / 60)}m`}
          icon={<Activity className="h-4 w-4" />}
        />
      </div>

      {/* Active Alerts + Fraud/Quota Policy Grid */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Alerts */}
        <Card className="lg:col-span-7">
          <CardHeader>
            <div>
              <CardTitle>Health & Fraud Alerts</CardTitle>
              <p className="mt-0.5 text-xs text-ink-secondary">
                Evaluated automatically against DB, AMI, storage quota, outbound velocity, and denied auth spikes.
              </p>
            </div>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {data.alerts.length === 0 ? (
              <div className="flex items-center gap-2 rounded-md border border-emerald-500/25 bg-emerald-500/5 p-3 text-xs text-ink">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                Zero active or historical operational alerts recorded.
              </div>
            ) : (
              data.alerts.slice(0, 8).map((alert) => (
                <div
                  key={alert.id}
                  className={`flex flex-col gap-2 rounded-md border p-3 text-xs sm:flex-row sm:items-center sm:justify-between ${
                    alert.resolvedAt
                      ? "border-border bg-subtle/40 opacity-75"
                      : alert.severity === "critical"
                        ? "border-red-500/30 bg-red-500/5"
                        : "border-amber-500/30 bg-amber-500/10"
                  }`}
                >
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                      <span className="font-semibold text-ink">{alert.title}</span>
                      <Badge
                        tone={
                          alert.resolvedAt
                            ? "ok"
                            : alert.severity === "critical"
                              ? "err"
                              : "warn"
                        }
                      >
                        {alert.resolvedAt ? "RESOLVED" : alert.severity.toUpperCase()}
                      </Badge>
                    </div>
                    <p className="text-ink-secondary">{alert.message}</p>
                    <p className="font-mono text-[11px] text-ink-muted">
                      {new Date(alert.createdAt).toLocaleString()}
                      {alert.acknowledgedBy ? ` · Acked by ${alert.acknowledgedBy}` : ""}
                    </p>
                  </div>
                  {canWrite && !alert.resolvedAt && !alert.acknowledgedAt ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void handleAckAlert(alert.id)}
                    >
                      Acknowledge
                    </Button>
                  ) : null}
                </div>
              ))
            )}
          </CardContent>
        </Card>

        {/* Quota & Toll-Fraud Controls */}
        <Card className="lg:col-span-5">
          <CardHeader>
            <div>
              <CardTitle>Quotas & Toll-Fraud Guardrails</CardTitle>
              <p className="mt-0.5 text-xs text-ink-secondary">
                Enforced on audio uploads and Asterisk outbound dialplan contexts.
              </p>
            </div>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSavePolicy} className="space-y-3">
              {policyError ? <ErrorState title="Update failed" description={policyError} /> : null}
              <div className="space-y-1.5">
                <Label htmlFor="ops-quota">Storage Quota (MB)</Label>
                <Input
                  id="ops-quota"
                  type="number"
                  min={64}
                  max={1048576}
                  disabled={!canWrite}
                  value={storageQuotaMb}
                  onChange={(e) => setStorageQuotaMb(e.target.value)}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="ops-conc">Max Concurrent Outbound</Label>
                  <Input
                    id="ops-conc"
                    type="number"
                    min={1}
                    max={200}
                    disabled={!canWrite}
                    value={maxConcurrentOutbound}
                    onChange={(e) => setMaxConcurrentOutbound(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ops-vel">Max Outbound / Hour</Label>
                  <Input
                    id="ops-vel"
                    type="number"
                    min={1}
                    max={5000}
                    disabled={!canWrite}
                    value={maxOutboundPerHour}
                    onChange={(e) => setMaxOutboundPerHour(e.target.value)}
                  />
                </div>
              </div>
              <label className="flex cursor-pointer items-center gap-2 rounded-md border border-border bg-subtle/50 px-3 py-2 text-xs font-medium text-ink">
                <input
                  type="checkbox"
                  disabled={!canWrite}
                  checked={blockIntl}
                  onChange={(e) => setBlockIntl(e.target.checked)}
                />
                Block International Outbound Routes by Default (Toll-Fraud Protection)
              </label>
              {canWrite ? (
                <Button type="submit" size="sm" disabled={savingPolicy} className="w-full">
                  {savingPolicy ? "Saving…" : "Save Guardrails"}
                </Button>
              ) : null}
            </form>
          </CardContent>
        </Card>
      </div>

      {/* Encrypted Backup History */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Encrypted Backups (AES-256-GCM)</CardTitle>
            <p className="mt-0.5 text-xs text-ink-secondary">
              Includes PostgreSQL SQL dump, generated Asterisk configs, audio prompts, voicemail, and recordings. Run{" "}
              <code className="font-mono text-ink">npm run ops:restore-verify</code> to verify clean-environment restores.
            </p>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {data.backups.length === 0 ? (
            <div className="p-5 text-xs text-ink-muted">
              No encrypted backups created yet. Click &quot;Create Encrypted Backup&quot; to archive PostgreSQL and PBX media.
            </div>
          ) : (
            <TableContainer className="rounded-none border-0">
              <table className="w-full min-w-[700px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-subtle/60 uppercase tracking-wider text-ink-muted">
                    <th className="px-4 py-2.5 font-medium">Backup Key</th>
                    <th className="px-4 py-2.5 font-medium">Encryption & Integrity</th>
                    <th className="px-4 py-2.5 font-medium">Size</th>
                    <th className="px-4 py-2.5 font-medium">Restore Proof</th>
                    <th className="px-4 py-2.5 font-medium">Created</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.backups.map((b) => (
                    <tr key={b.id} className="hover:bg-hover/60">
                      <td className="px-4 py-2.5 font-mono font-medium text-ink">
                        {b.backupKey}
                        <div className="font-sans text-[11px] text-ink-muted">
                          {b.actorEmail ?? "cli"}
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <Badge tone="ok">AES-256-GCM</Badge>
                        <div className="mt-0.5 font-mono text-[10px] text-ink-muted">
                          SHA-256 {b.sha256.slice(0, 16)}…
                        </div>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-ink-secondary">
                        {formatBytes(b.sizeBytes)}
                      </td>
                      <td className="px-4 py-2.5">
                        <Badge tone={b.restoreVerified ? "ok" : "neutral"}>
                          {b.restoreVerified ? "Restore Verified" : "Pending Verify"}
                        </Badge>
                      </td>
                      <td className="px-4 py-2.5 text-ink-secondary">
                        {new Date(b.createdAt).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableContainer>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={backupOpen}
        onClose={() => setBackupOpen(false)}
        onConfirm={() => void handleCreateBackup()}
        title="Create AES-256-GCM encrypted backup?"
        description="Exports PostgreSQL (pg_dump), generated Asterisk configs, audio prompts, voicemails, and recordings into an authenticated encrypted archive."
        confirmLabel="Create Encrypted Backup"
        loading={creatingBackup}
      />
    </div>
  );
}
