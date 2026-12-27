"use client";

import { useState } from "react";
import Link from "next/link";
import {
  Disc,
  PlayCircle,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  EmptyState,
  Input,
  TableContainer,
} from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";

export interface RecordingDto {
  id: string;
  storageId: string;
  callSessionId: string | null;
  direction: "INTERNAL" | "INBOUND" | "OUTBOUND";
  callerNumber: string;
  calleeNumber: string;
  consentAnnounced: boolean;
  durationSeconds: number;
  fileSizeBytes: number;
  recordedAt: string;
  expiresAt: string;
  streamUrl: string;
}

export interface RetentionRunDto {
  id: string;
  mode: string;
  retentionDays: number;
  cutoffAt: string;
  recordingsMatched: number;
  recordingsDeleted: number;
  voicemailsMatched: number;
  voicemailsDeleted: number;
  bytesReclaimed: number;
  actorEmail: string | null;
  createdAt: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function RecordingsView({
  initialRecordings,
  initialPolicy,
  initialRuns,
  canDelete,
  canRunRetention,
}: {
  initialRecordings: RecordingDto[];
  initialPolicy: {
    recordingEnabled: boolean;
    recordingConsentRequired: boolean;
    retentionDays: number;
  };
  initialRuns: RetentionRunDto[];
  canDelete: boolean;
  canRunRetention: boolean;
}) {
  const { pushToast } = useToast();
  const [recordings, setRecordings] = useState<RecordingDto[]>(initialRecordings);
  const [runs, setRuns] = useState<RetentionRunDto[]>(initialRuns);
  const [search, setSearch] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<RecordingDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [retentionBusy, setRetentionBusy] = useState(false);
  const [confirmPurgeOpen, setConfirmPurgeOpen] = useState(false);

  const filtered = recordings.filter((r) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      r.callerNumber.toLowerCase().includes(q) ||
      r.calleeNumber.toLowerCase().includes(q) ||
      r.storageId.toLowerCase().includes(q)
    );
  });

  const reloadAll = async () => {
    setRefreshing(true);
    try {
      const [recRes, retRes] = await Promise.all([
        fetch("/api/v1/recordings", { cache: "no-store" }),
        fetch("/api/v1/retention", { cache: "no-store" }),
      ]);
      const recBody = (await recRes.json()) as {
        ok?: boolean;
        data?: { recordings: RecordingDto[] };
      };
      if (recBody.ok && recBody.data) setRecordings(recBody.data.recordings);
      if (retRes.ok) {
        const retBody = (await retRes.json()) as {
          ok?: boolean;
          data?: { runs: RetentionRunDto[] };
        };
        if (retBody.ok && retBody.data) setRuns(retBody.data.runs);
      }
    } finally {
      setRefreshing(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/v1/recordings/${deleteTarget.id}`, { method: "DELETE" });
      const body = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !body.ok) {
        throw new Error(body.error?.message ?? "Failed to delete recording.");
      }
      setRecordings((prev) => prev.filter((r) => r.id !== deleteTarget.id));
      pushToast({ variant: "success", title: "Recording purged and audited" });
      setDeleteTarget(null);
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Delete failed",
        description: err instanceof Error ? err.message : "Could not delete recording",
      });
    } finally {
      setDeleting(false);
    }
  };

  const runRetention = async (mode: "DRY_RUN" | "EXECUTE") => {
    setRetentionBusy(true);
    try {
      const res = await fetch("/api/v1/retention", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      const body = (await res.json()) as {
        ok?: boolean;
        data?: RetentionRunDto;
        error?: { message?: string };
      };
      if (!res.ok || !body.ok || !body.data) {
        throw new Error(body.error?.message ?? "Retention job failed.");
      }
      const d = body.data;
      setConfirmPurgeOpen(false);
      pushToast({
        variant: "success",
        title: mode === "DRY_RUN" ? "Retention Dry-Run Complete" : "Retention Purge Executed",
        description:
          mode === "DRY_RUN"
            ? `Matched ${d.recordingsMatched} recording(s) and ${d.voicemailsMatched} voicemail(s) (${formatBytes(d.bytesReclaimed)}). Zero files deleted.`
            : `Deleted ${d.recordingsDeleted} recording(s) and ${d.voicemailsDeleted} voicemail(s), reclaiming ${formatBytes(d.bytesReclaimed)}.`,
      });
      await reloadAll();
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Retention job failed",
        description: err instanceof Error ? err.message : "Error running retention policy",
      });
    } finally {
      setRetentionBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Call Recordings</h1>
          <p className="mt-0.5 text-sm text-ink-secondary">
            Protected MixMonitor call recordings with HTTP Range playback, consent tracking, and retention governance.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-ink-muted" />
            <Input
              aria-label="Search recordings"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter caller / storage ID…"
              className="h-8 w-48 pl-8 text-xs"
            />
          </div>
          <Button variant="outline" size="sm" onClick={reloadAll} disabled={refreshing}>
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Sync
          </Button>
        </div>
      </div>

      {/* Explicit Recording & Consent Policy Banner */}
      <div
        className={`flex flex-col gap-3 rounded-lg border p-3.5 sm:flex-row sm:items-center sm:justify-between ${
          initialPolicy.recordingEnabled
            ? "border-amber-500/30 bg-amber-500/10"
            : "border-border bg-subtle/60"
        }`}
      >
        <div className="flex items-start gap-2.5 text-xs">
          {initialPolicy.recordingEnabled ? (
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          ) : (
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
          )}
          <div>
            <p className="font-medium text-ink">
              Call Recording is currently{" "}
              {initialPolicy.recordingEnabled ? "ENABLED" : "DISABLED (safe default)"} · Retention{" "}
              {initialPolicy.retentionDays} days
            </p>
            <p className="mt-0.5 text-ink-secondary">
              {initialPolicy.recordingConsentRequired
                ? "Consent announcement workflow is required before recording. Review Canadian privacy and consent laws before enabling live recording."
                : "Consent announcement is optional in settings. Verify applicable consent laws before enabling live recording."}
            </p>
          </div>
        </div>
        <Link href="/settings" className="shrink-0">
          <Button variant="outline" size="sm">
            Policy Settings
          </Button>
        </Link>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={<Disc className="h-5 w-5" />}
          title="No call recordings stored"
          description={
            initialPolicy.recordingEnabled
              ? "Bridged MixMonitor recordings will appear here automatically after calls complete."
              : "Call recording is disabled by default. Enable recording policy in Settings and apply PBX config to record calls."
          }
        />
      ) : (
        <TableContainer>
          <table className="w-full min-w-[780px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border bg-subtle/60 text-xs uppercase tracking-wider text-ink-muted">
                <th className="px-4 py-2.5 font-medium">Call Participants</th>
                <th className="px-4 py-2.5 font-medium">Consent & Direction</th>
                <th className="px-4 py-2.5 font-medium">Recorded / Expires</th>
                <th className="px-4 py-2.5 font-medium">Protected Playback</th>
                {canDelete ? <th className="px-4 py-2.5 text-right font-medium">Actions</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filtered.map((rec) => (
                <tr key={rec.id} className="hover:bg-hover/60">
                  <td className="px-4 py-3">
                    <div className="font-mono text-xs font-medium text-ink">
                      {rec.callerNumber} → {rec.calleeNumber}
                    </div>
                    <div className="font-mono text-[11px] text-ink-muted">{rec.storageId}</div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone="neutral">{rec.direction}</Badge>
                      <Badge tone={rec.consentAnnounced ? "ok" : "warn"}>
                        {rec.consentAnnounced ? "Consent Announced" : "No Announcement"}
                      </Badge>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs text-ink-secondary">
                    <div>
                      {new Date(rec.recordedAt).toLocaleString()} ({rec.durationSeconds}s ·{" "}
                      {formatBytes(rec.fileSizeBytes)})
                    </div>
                    <div className="text-ink-muted">
                      Expires {new Date(rec.expiresAt).toLocaleDateString()}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <audio
                      controls
                      preload="none"
                      src={rec.streamUrl}
                      className="h-8 w-56 max-w-full"
                    />
                  </td>
                  {canDelete ? (
                    <td className="px-4 py-3 text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Delete recording ${rec.storageId}`}
                        onClick={() => setDeleteTarget(rec)}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-red-600 dark:text-red-400" />
                      </Button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </TableContainer>
      )}

      {/* Retention Governance Panel */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Retention Policy & Purge History</CardTitle>
            <p className="mt-0.5 text-xs text-ink-secondary">
              Preview expired media safely with a dry-run before permanently deleting files older than{" "}
              {initialPolicy.retentionDays} days.
            </p>
          </div>
          {canRunRetention ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => runRetention("DRY_RUN")}
                disabled={retentionBusy}
              >
                <PlayCircle className="h-3.5 w-3.5" />
                Run Dry-Run
              </Button>
              <Button
                variant="destructive"
                size="sm"
                onClick={() => setConfirmPurgeOpen(true)}
                disabled={retentionBusy}
              >
                <Trash2 className="h-3.5 w-3.5" />
                Execute Purge
              </Button>
            </div>
          ) : null}
        </CardHeader>
        <CardContent className="p-0">
          {runs.length === 0 ? (
            <div className="p-5 text-xs text-ink-muted">
              No retention jobs have been executed yet. Run a dry-run to preview expired media safely.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-subtle/60 uppercase tracking-wider text-ink-muted">
                    <th className="px-4 py-2.5 font-medium">Mode</th>
                    <th className="px-4 py-2.5 font-medium">Cutoff</th>
                    <th className="px-4 py-2.5 font-medium">Recordings</th>
                    <th className="px-4 py-2.5 font-medium">Voicemails</th>
                    <th className="px-4 py-2.5 font-medium">Storage</th>
                    <th className="px-4 py-2.5 font-medium">Actor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {runs.map((run) => (
                    <tr key={run.id}>
                      <td className="px-4 py-2.5">
                        <Badge tone={run.mode === "EXECUTE" ? "warn" : "accent"}>
                          {run.mode}
                        </Badge>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-ink-secondary">
                        {new Date(run.cutoffAt).toLocaleDateString()} ({run.retentionDays}d)
                      </td>
                      <td className="px-4 py-2.5 text-ink">
                        {run.recordingsDeleted}/{run.recordingsMatched} deleted
                      </td>
                      <td className="px-4 py-2.5 text-ink">
                        {run.voicemailsDeleted}/{run.voicemailsMatched} deleted
                      </td>
                      <td className="px-4 py-2.5 font-mono text-ink-secondary">
                        {formatBytes(run.bytesReclaimed)}
                      </td>
                      <td className="px-4 py-2.5 text-ink-muted">{run.actorEmail ?? "system"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="Delete call recording?"
        description="Permanently deletes the recording WAV file from disk and marks the metadata record deleted."
        confirmLabel="Delete Recording"
        destructive
        loading={deleting}
      />

      <ConfirmDialog
        open={confirmPurgeOpen}
        onClose={() => setConfirmPurgeOpen(false)}
        onConfirm={() => runRetention("EXECUTE")}
        title={`Execute retention purge (> ${initialPolicy.retentionDays} days)?`}
        description="Permanently deletes all recordings and voicemails older than the configured retention cutoff. Run a Dry-Run first to inspect matched counts."
        confirmLabel="Execute Retention Purge"
        destructive
        loading={retentionBusy}
      />
    </div>
  );
}
