"use client";

import { useState, type FormEvent } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  History,
  KeyRound,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  UploadCloud,
} from "lucide-react";
import type { AgentConfigValidationDto } from "@/server/pbx-client";
import { formatDateTimeInTz } from "@/lib/utils";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Input,
  Label,
  Modal,
  Select,
  Switch,
  TableContainer,
  type StatusTone,
} from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";

export interface ExtensionRowDto {
  id: string;
  instanceId: string;
  number: string;
  displayName: string;
  callerIdName: string;
  callerIdNumber: string;
  sipUsername: string;
  secretVersion: number;
  voicemailEnabled: boolean;
  hasVoicemailPin: boolean;
  outboundPermission: "INTERNAL_ONLY" | "LOCAL" | "NATIONAL" | "INTERNATIONAL";
  maxContacts: number;
  enabled: boolean;
  version: number;
  assignedUsers: string[];
  liveStatus: string;
  contactStatus: string | null;
  rttMs: number | null;
  updatedAt: string;
}

export interface ConfigRevisionDto {
  id: string;
  revisionNumber: number;
  configHash: string;
  status: string;
  createdByEmail: string | null;
  appliedAt: string | null;
  createdAt: string;
  extensionCount: number;
}

export interface ConfigApplyJobDto {
  id: string;
  operation: string;
  status: string;
  revisionNumber: number;
  actorEmail: string | null;
  correlationId: string;
  activeCallsDuringReload: number;
  failureReason: string | null;
  startedAt: string;
  finishedAt: string | null;
}

interface OneTimeCreds {
  sipUsername: string;
  sipSecret: string;
  voicemailPin?: string | null;
  sipPort: number;
  reason: string;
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

function revStatusTone(status: string): StatusTone {
  if (status === "APPLIED" || status === "SUCCEEDED") return "ok";
  if (status === "ROLLED_BACK" || status === "RUNNING") return "warn";
  if (status === "FAILED") return "err";
  return "neutral";
}

export function ExtensionsView({
  initialExtensions,
  initialRevisions,
  initialJobs,
  initialValidation,
  agentReachable: initialAgentReachable,
  canWrite,
  timezone,
}: {
  initialExtensions: ExtensionRowDto[];
  initialRevisions: ConfigRevisionDto[];
  initialJobs: ConfigApplyJobDto[];
  initialValidation: AgentConfigValidationDto | null;
  agentReachable: boolean;
  canWrite: boolean;
  timezone: string;
}) {
  const { pushToast } = useToast();
  const [extensions, setExtensions] = useState<ExtensionRowDto[]>(initialExtensions);
  const [revisions, setRevisions] = useState<ConfigRevisionDto[]>(initialRevisions);
  const [jobs, setJobs] = useState<ConfigApplyJobDto[]>(initialJobs);
  const [validation, setValidation] = useState<AgentConfigValidationDto | null>(initialValidation);
  const [agentReachable, setAgentReachable] = useState(initialAgentReachable);

  const [search, setSearch] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Create / Edit modal state
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ExtensionRowDto | null>(null);
  const [number, setNumber] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [callerIdName, setCallerIdName] = useState("");
  const [voicemailEnabled, setVoicemailEnabled] = useState(true);
  const [voicemailPin, setVoicemailPin] = useState("");
  const [outboundPermission, setOutboundPermission] = useState<
    "INTERNAL_ONLY" | "LOCAL" | "NATIONAL" | "INTERNATIONAL"
  >("INTERNAL_ONLY");
  const [maxContacts, setMaxContacts] = useState("2");
  const [enabled, setEnabled] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // One-time credentials reveal modal
  const [oneTimeCreds, setOneTimeCreds] = useState<OneTimeCreds | null>(null);

  // Confirmation dialogs
  const [applyConfirmOpen, setApplyConfirmOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const [validating, setValidating] = useState(false);
  const [rotateTarget, setRotateTarget] = useState<ExtensionRowDto | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ExtensionRowDto | null>(null);
  const [rollbackTarget, setRollbackTarget] = useState<ConfigRevisionDto | null>(null);
  const [mutating, setMutating] = useState(false);

  const reloadAll = async () => {
    setRefreshing(true);
    setError(null);
    try {
      const [extRes, revRes] = await Promise.all([
        fetch("/api/v1/extensions", { cache: "no-store" }),
        fetch("/api/v1/config/revisions", { cache: "no-store" }),
      ]);
      const extBody = (await extRes.json()) as {
        ok?: boolean;
        data?: { agentReachable: boolean; extensions: ExtensionRowDto[] };
      };
      const revBody = (await revRes.json()) as {
        ok?: boolean;
        data?: {
          agentReachable: boolean;
          validation: AgentConfigValidationDto | null;
          revisions: ConfigRevisionDto[];
          jobs: ConfigApplyJobDto[];
        };
      };
      if (extBody.ok && extBody.data) {
        setExtensions(extBody.data.extensions);
        setAgentReachable(extBody.data.agentReachable);
      }
      if (revBody.ok && revBody.data) {
        setRevisions(revBody.data.revisions);
        setJobs(revBody.data.jobs);
        setValidation(revBody.data.validation);
        setAgentReachable(revBody.data.agentReachable);
      }
    } catch {
      setError("Failed to refresh extensions and configuration status.");
    } finally {
      setRefreshing(false);
    }
  };

  const openCreateModal = () => {
    setEditing(null);
    setNumber("");
    setDisplayName("");
    setCallerIdName("");
    setVoicemailEnabled(true);
    setVoicemailPin("");
    setOutboundPermission("INTERNAL_ONLY");
    setMaxContacts("2");
    setEnabled(true);
    setFormError(null);
    setFormOpen(true);
  };

  const openEditModal = (ext: ExtensionRowDto) => {
    setEditing(ext);
    setNumber(ext.number);
    setDisplayName(ext.displayName);
    setCallerIdName(ext.callerIdName);
    setVoicemailEnabled(ext.voicemailEnabled);
    setVoicemailPin("");
    setOutboundPermission(ext.outboundPermission);
    setMaxContacts(String(ext.maxContacts));
    setEnabled(ext.enabled);
    setFormError(null);
    setFormOpen(true);
  };

  const handleSaveExtension = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      if (editing) {
        const res = await fetch(`/api/v1/extensions/${editing.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            displayName: displayName.trim(),
            callerIdName: callerIdName.trim() || displayName.trim(),
            voicemailEnabled,
            ...(voicemailPin.trim() ? { voicemailPin: voicemailPin.trim() } : {}),
            outboundPermission,
            maxContacts: Number(maxContacts),
            enabled,
            version: editing.version,
          }),
        });
        const body = (await res.json()) as { ok?: boolean; error?: { message?: string } };
        if (!res.ok || !body.ok) {
          throw new Error(body.error?.message ?? "Failed to update extension.");
        }
        setFormOpen(false);
        pushToast({
          variant: "success",
          title: `Extension ${editing.number} saved`,
          description: "Apply configuration to publish changes to Asterisk.",
        });
        await reloadAll();
      } else {
        const res = await fetch("/api/v1/extensions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            number: number.trim(),
            displayName: displayName.trim(),
            callerIdName: callerIdName.trim() || displayName.trim(),
            voicemailEnabled,
            ...(voicemailPin.trim() ? { voicemailPin: voicemailPin.trim() } : {}),
            outboundPermission,
            maxContacts: Number(maxContacts),
            enabled,
          }),
        });
        const body = (await res.json()) as {
          ok?: boolean;
          data?: {
            extension: ExtensionRowDto;
            oneTimeCredentials: {
              sipUsername: string;
              sipSecret: string;
              voicemailPin: string | null;
              sipPort: number;
            };
          };
          error?: { message?: string };
        };
        if (!res.ok || !body.ok || !body.data) {
          throw new Error(body.error?.message ?? "Failed to create extension.");
        }
        setFormOpen(false);
        setOneTimeCreds({
          ...body.data.oneTimeCredentials,
          reason: `Extension ${body.data.extension.number} created`,
        });
        pushToast({
          variant: "success",
          title: `Extension ${body.data.extension.number} created`,
          description: "Copy the one-time SIP secret, then click Apply Changes to activate in Asterisk.",
        });
        await reloadAll();
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Operation failed.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleValidate = async () => {
    setValidating(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/config/validate", { method: "POST" });
      const body = (await res.json()) as {
        ok?: boolean;
        data?: AgentConfigValidationDto;
        error?: { message?: string };
      };
      if (!res.ok || !body.ok || !body.data) {
        throw new Error(body.error?.message ?? "Validation failed.");
      }
      setValidation(body.data);
      pushToast({
        variant: body.data.valid ? "success" : "error",
        title: body.data.valid ? "Configuration valid" : "Validation errors found",
        description: body.data.valid
          ? `${body.data.enabledExtensions.length} enabled extension(s) ready to publish.`
          : body.data.errors.join(" "),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Validation request failed";
      setError(msg);
      pushToast({ variant: "error", title: "Validation failed", description: msg });
    } finally {
      setValidating(false);
    }
  };

  const handleApply = async () => {
    setApplying(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/config/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const body = (await res.json()) as {
        ok?: boolean;
        data?: { revision?: { revisionNumber?: number } };
        error?: { message?: string };
      };
      if (!res.ok || !body.ok) {
        throw new Error(body.error?.message ?? "Apply failed and was rolled back.");
      }
      setApplyConfirmOpen(false);
      pushToast({
        variant: "success",
        title: `Configuration applied (Rev #${body.data?.revision?.revisionNumber ?? ""})`,
        description: "Asterisk PJSIP, dialplan, and voicemail reloaded and verified.",
      });
      await reloadAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Config apply failed";
      setError(msg);
      setApplyConfirmOpen(false);
      pushToast({ variant: "error", title: "Apply failed", description: msg });
      await reloadAll();
    } finally {
      setApplying(false);
    }
  };

  const handleRotateSecret = async () => {
    if (!rotateTarget) return;
    setMutating(true);
    try {
      const res = await fetch(`/api/v1/extensions/${rotateTarget.id}/rotate-secret`, {
        method: "POST",
      });
      const body = (await res.json()) as {
        ok?: boolean;
        data?: {
          oneTimeCredentials: { sipUsername: string; sipSecret: string; sipPort: number };
        };
        error?: { message?: string };
      };
      if (!res.ok || !body.ok || !body.data) {
        throw new Error(body.error?.message ?? "Failed to rotate SIP secret.");
      }
      setOneTimeCreds({
        ...body.data.oneTimeCredentials,
        reason: `Rotated SIP secret for extension ${rotateTarget.number}`,
      });
      setRotateTarget(null);
      pushToast({
        variant: "success",
        title: `Rotated secret for ${rotateTarget.number}`,
        description: "Apply configuration to activate the rotated credential in Asterisk.",
      });
      await reloadAll();
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Rotation failed",
        description: err instanceof Error ? err.message : "Could not rotate secret",
      });
      setRotateTarget(null);
    } finally {
      setMutating(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setMutating(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/extensions/${deleteTarget.id}`, {
        method: "DELETE",
      });
      const body = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !body.ok) {
        throw new Error(body.error?.message ?? "Could not delete extension.");
      }
      pushToast({
        variant: "success",
        title: `Extension ${deleteTarget.number} deleted`,
        description: "Apply configuration to remove it from Asterisk.",
      });
      setDeleteTarget(null);
      await reloadAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Delete blocked";
      setError(msg);
      pushToast({ variant: "error", title: "Delete blocked", description: msg });
      setDeleteTarget(null);
    } finally {
      setMutating(false);
    }
  };

  const handleRollback = async () => {
    if (!rollbackTarget) return;
    setMutating(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/config/rollback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetRevisionId: rollbackTarget.id }),
      });
      const body = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !body.ok) {
        throw new Error(body.error?.message ?? "Rollback failed.");
      }
      pushToast({
        variant: "success",
        title: `Rolled back to Revision #${rollbackTarget.revisionNumber}`,
        description: "Asterisk reloaded and verified known-good snapshot.",
      });
      setRollbackTarget(null);
      await reloadAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Rollback failed";
      setError(msg);
      pushToast({ variant: "error", title: "Rollback failed", description: msg });
      setRollbackTarget(null);
    } finally {
      setMutating(false);
    }
  };

  const copyText = (label: string, val: string) => {
    void navigator.clipboard?.writeText(val);
    pushToast({ variant: "info", title: `Copied ${label}` });
  };

  const filtered = extensions.filter((e) => {
    if (!search.trim()) return true;
    const q = search.trim().toLowerCase();
    return (
      e.number.toLowerCase().includes(q) ||
      e.displayName.toLowerCase().includes(q) ||
      e.callerIdName.toLowerCase().includes(q)
    );
  });

  const hasPending = Boolean(validation?.hasPendingChanges);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Extensions</h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Provision typed PJSIP endpoints, rotate encrypted credentials, and publish validated
            configuration revisions to Asterisk.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={reloadAll} disabled={refreshing}>
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          {canWrite ? (
            <Button variant="primary" size="sm" onClick={openCreateModal}>
              <Plus className="h-4 w-4" />
              New extension
            </Button>
          ) : (
            <Badge tone="neutral">Read-only</Badge>
          )}
        </div>
      </div>

      {/* Desired vs Applied Provisioning Banner */}
      <div
        className={`flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:justify-between ${
          !agentReachable
            ? "border-red-500/30 bg-red-500/5"
            : hasPending
              ? "border-amber-500/30 bg-amber-500/10"
              : "border-emerald-500/25 bg-emerald-500/5"
        }`}
      >
        <div className="flex items-start gap-2.5">
          {!agentReachable ? (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
          ) : hasPending ? (
            <UploadCloud className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          ) : (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
          )}
          <div className="text-xs">
            <p className="font-medium text-ink">
              {!agentReachable
                ? "PBX Agent Offline — Config validation and apply are unavailable"
                : hasPending
                  ? "Unapplied draft changes waiting to publish to Asterisk"
                  : `Applied configuration in sync (Revision #${validation?.appliedRevisionNumber ?? "—"})`}
            </p>
            <p className="mt-0.5 text-ink-secondary">
              {validation
                ? `Desired hash ${validation.desiredHash?.slice(0, 12) ?? "—"} · Applied hash ${validation.appliedHash?.slice(0, 12) ?? "none"} · ${validation.enabledExtensions.length} enabled endpoint(s)`
                : "Start services/pbx-agent to inspect desired vs applied Asterisk state."}
            </p>
          </div>
        </div>
        {canWrite && agentReachable ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={handleValidate} disabled={validating}>
              <ShieldCheck className="h-3.5 w-3.5" />
              {validating ? "Validating…" : "Validate"}
            </Button>
            <Button
              variant={hasPending ? "primary" : "secondary"}
              size="sm"
              onClick={() => setApplyConfirmOpen(true)}
              disabled={applying}
            >
              <UploadCloud className="h-3.5 w-3.5" />
              {applying ? "Applying…" : "Apply to Asterisk"}
            </Button>
          </div>
        ) : null}
      </div>

      {error ? <ErrorState description={error} /> : null}

      {/* Search Bar */}
      <div className="relative max-w-xs">
        <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-ink-muted" />
        <Input
          aria-label="Search extensions"
          placeholder="Search extension or name…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="pl-9"
        />
      </div>

      {/* Extensions Table */}
      {filtered.length === 0 ? (
        <EmptyState
          icon={<Phone className="h-5 w-5" />}
          title="No extensions found"
          description="Create an extension or adjust your search filter."
        />
      ) : (
        <TableContainer>
          <table className="w-full min-w-[820px] text-left text-xs">
            <thead className="border-b border-border bg-subtle/60 text-ink-secondary">
              <tr>
                <th className="px-4 py-3 font-medium">Extension</th>
                <th className="px-4 py-3 font-medium">Caller ID</th>
                <th className="px-4 py-3 font-medium">Live Status</th>
                <th className="px-4 py-3 font-medium">Voicemail</th>
                <th className="px-4 py-3 font-medium">Outbound Policy</th>
                <th className="px-4 py-3 font-medium">Secret</th>
                {canWrite ? <th className="px-4 py-3 text-right font-medium">Actions</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filtered.map((ext) => (
                <tr key={ext.id} className="hover:bg-hover/60">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-ink">{ext.number}</span>
                      {!ext.enabled ? <Badge tone="neutral">Disabled</Badge> : null}
                    </div>
                    <div className="text-ink-secondary">{ext.displayName}</div>
                    {ext.assignedUsers.length > 0 ? (
                      <div className="mt-0.5 text-[10px] text-ink-muted">
                        Assigned: {ext.assignedUsers.join(", ")}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-4 py-3 text-ink-secondary">
                    {ext.callerIdName}{" "}
                    <span className="font-mono text-ink-muted">&lt;{ext.callerIdNumber}&gt;</span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      <Badge tone={presenceTone(ext.liveStatus)} dot>
                        {ext.liveStatus}
                      </Badge>
                      {ext.rttMs !== null ? (
                        <span className="font-mono text-[10px] text-ink-muted">
                          {ext.rttMs} ms
                        </span>
                      ) : null}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <Badge tone={ext.voicemailEnabled ? "ok" : "neutral"}>
                      {ext.voicemailEnabled ? "Enabled" : "Off"}
                    </Badge>
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-ink-secondary">
                    {ext.outboundPermission}
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-ink-muted">
                    v{ext.secretVersion} (encrypted)
                  </td>
                  {canWrite ? (
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => openEditModal(ext)}
                          aria-label={`Edit extension ${ext.number}`}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setRotateTarget(ext)}
                          aria-label={`Rotate SIP secret for extension ${ext.number}`}
                          title="Rotate SIP secret"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setDeleteTarget(ext)}
                          aria-label={`Delete extension ${ext.number}`}
                          title="Delete extension"
                        >
                          <Trash2 className="h-3.5 w-3.5 text-red-600 dark:text-red-400" />
                        </Button>
                      </div>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </TableContainer>
      )}

      {/* Revisions & Apply Jobs */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Configuration Revisions</CardTitle>
              <CardDescription>
                Deterministic snapshots with one-click rollback to prior applied states.
              </CardDescription>
            </div>
            <History className="h-4 w-4 text-ink-muted" />
          </CardHeader>
          <CardContent className="p-0">
            {revisions.length === 0 ? (
              <div className="p-5">
                <EmptyState
                  icon={<History className="h-5 w-5" />}
                  title="No applied revisions yet"
                  description="Click Apply to Asterisk to snapshot and publish Revision #1."
                />
              </div>
            ) : (
              <div className="divide-y divide-border">
                {revisions.slice(0, 8).map((rev) => (
                  <div
                    key={rev.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-semibold text-ink">
                          Rev #{rev.revisionNumber}
                        </span>
                        <Badge tone={revStatusTone(rev.status)}>{rev.status}</Badge>
                        <span className="font-mono text-[10px] text-ink-muted">
                          {rev.configHash.slice(0, 10)}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-ink-muted">
                        {rev.extensionCount} ext(s) · {rev.createdByEmail ?? "system"} ·{" "}
                        {formatDateTimeInTz(rev.appliedAt ?? rev.createdAt, timezone)}
                      </p>
                    </div>
                    {canWrite &&
                    agentReachable &&
                    (rev.status === "APPLIED" || rev.status === "ROLLED_BACK") &&
                    rev.revisionNumber !== validation?.appliedRevisionNumber ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setRollbackTarget(rev)}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Rollback
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div>
              <CardTitle>Apply &amp; Reload Jobs</CardTitle>
              <CardDescription>
                Tracks active call checks, reloaded modules, and automatic rollbacks.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            {jobs.length === 0 ? (
              <div className="p-5">
                <EmptyState
                  icon={<UploadCloud className="h-5 w-5" />}
                  title="No apply jobs recorded"
                  description="Configuration apply and rollback jobs appear here with full audit details."
                />
              </div>
            ) : (
              <div className="divide-y divide-border">
                {jobs.slice(0, 8).map((job) => (
                  <div key={job.id} className="px-4 py-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-semibold text-ink">
                          {job.operation} Rev #{job.revisionNumber}
                        </span>
                        <Badge tone={revStatusTone(job.status)}>{job.status}</Badge>
                      </div>
                      <span className="font-mono text-[10px] text-ink-muted">
                        {formatDateTimeInTz(job.startedAt, timezone)}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-ink-secondary">
                      Actor: {job.actorEmail ?? "system"} · Active calls during reload:{" "}
                      <span className="font-mono">{job.activeCallsDuringReload}</span>
                    </p>
                    {job.failureReason ? (
                      <p className="mt-1 rounded border border-red-500/20 bg-red-500/5 px-2 py-1 text-[11px] text-red-700 dark:text-red-400">
                        {job.failureReason}
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Create / Edit Extension Modal */}
      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? `Edit extension ${editing.number}` : "Create PJSIP extension"}
        description={
          editing
            ? "Update extension metadata and policies. Apply changes to publish to Asterisk."
            : "A unique 20-character SIP authentication secret will be generated and encrypted with AES-256-GCM."
        }
        footer={
          <>
            <Button variant="outline" onClick={() => setFormOpen(false)} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" form="ext-form" variant="primary" disabled={submitting}>
              {submitting ? "Saving…" : editing ? "Save changes" : "Create extension"}
            </Button>
          </>
        }
      >
        <form id="ext-form" onSubmit={handleSaveExtension} className="space-y-3.5">
          {formError ? <ErrorState title="Validation error" description={formError} /> : null}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label
                htmlFor="ext-number"
                tooltip="3–6 digit internal extension number (no leading zero or wildcards)."
              >
                Extension Number
              </Label>
              <Input
                id="ext-number"
                required
                placeholder="103"
                value={number}
                onChange={(e) => setNumber(e.target.value)}
                disabled={Boolean(editing)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ext-name">Display Name</Label>
              <Input
                id="ext-name"
                required
                placeholder="Front Desk"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label
                htmlFor="ext-cid"
                tooltip="Name presented on internal calls. Letters, numbers, spaces, periods, hyphens only."
              >
                Caller ID Name
              </Label>
              <Input
                id="ext-cid"
                placeholder="Defaults to display name"
                value={callerIdName}
                onChange={(e) => setCallerIdName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label
                htmlFor="ext-outbound"
                tooltip="Restricts outbound calling classes. Keep INTERNAL_ONLY until approved trunks are configured in Phase 5."
              >
                Outbound Permission
              </Label>
              <Select
                id="ext-outbound"
                value={outboundPermission}
                onChange={(e) =>
                  setOutboundPermission(
                    e.target.value as "INTERNAL_ONLY" | "LOCAL" | "NATIONAL" | "INTERNATIONAL",
                  )
                }
              >
                <option value="INTERNAL_ONLY">Internal Only (Default)</option>
                <option value="LOCAL">Local</option>
                <option value="NATIONAL">National</option>
                <option value="INTERNATIONAL">International</option>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label
                htmlFor="ext-pin"
                tooltip="4–8 digit PIN for checking voicemail via *97. Leave blank to auto-generate (or keep existing on edit)."
              >
                Voicemail PIN (optional)
              </Label>
              <Input
                id="ext-pin"
                inputMode="numeric"
                placeholder={editing ? "Leave blank to keep existing" : "Auto-generated if blank"}
                value={voicemailPin}
                onChange={(e) => setVoicemailPin(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label
                htmlFor="ext-contacts"
                tooltip="Maximum simultaneous SIP device registrations (e.g., desk phone + softphone)."
              >
                Max Contacts (1–5)
              </Label>
              <Input
                id="ext-contacts"
                type="number"
                min={1}
                max={5}
                value={maxContacts}
                onChange={(e) => setMaxContacts(e.target.value)}
              />
            </div>
          </div>

          <div className="flex items-center justify-between rounded-md border border-border p-3">
            <div>
              <Label htmlFor="ext-vm-toggle">Enable Voicemail Mailbox</Label>
              <p className="mt-0.5 text-[11px] text-ink-secondary">
                Route unanswered/busy calls to Comedian Mail (`*97` retrieval).
              </p>
            </div>
            <Switch
              id="ext-vm-toggle"
              ariaLabel="Enable Voicemail Mailbox"
              checked={voicemailEnabled}
              onCheckedChange={setVoicemailEnabled}
            />
          </div>

          <div className="flex items-center justify-between rounded-md border border-border p-3">
            <div>
              <Label htmlFor="ext-enabled-toggle">Extension Enabled</Label>
              <p className="mt-0.5 text-[11px] text-ink-secondary">
                Disabled extensions are excluded from generated Asterisk PJSIP config.
              </p>
            </div>
            <Switch
              id="ext-enabled-toggle"
              ariaLabel="Extension Enabled"
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          </div>
        </form>
      </Modal>

      {/* One-time SIP Credentials Modal */}
      <Modal
        open={oneTimeCreds !== null}
        onClose={() => setOneTimeCreds(null)}
        title={oneTimeCreds?.reason ?? "One-time SIP Credentials"}
        description="Save these credentials now. SIP secrets are stored encrypted and are never displayed again in list views."
        footer={
          <Button variant="primary" onClick={() => setOneTimeCreds(null)}>
            I have saved these credentials
          </Button>
        }
      >
        {oneTimeCreds ? (
          <div className="space-y-3 text-xs">
            <div className="flex items-center justify-between rounded-md border border-border bg-subtle px-3 py-2">
              <div>
                <p className="text-[11px] text-ink-muted">SIP Username / Server Port</p>
                <p className="font-mono font-semibold text-ink">
                  {oneTimeCreds.sipUsername} (UDP :{oneTimeCreds.sipPort})
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => copyText("username", oneTimeCreds.sipUsername)}
              >
                <Copy className="h-3.5 w-3.5" />
              </Button>
            </div>
            <div className="flex items-center justify-between rounded-md border border-border bg-subtle px-3 py-2">
              <div className="min-w-0">
                <p className="text-[11px] text-ink-muted">SIP Password (One-time display)</p>
                <p className="truncate font-mono font-semibold text-ink">
                  {oneTimeCreds.sipSecret}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => copyText("SIP secret", oneTimeCreds.sipSecret)}
              >
                <Copy className="h-3.5 w-3.5" />
              </Button>
            </div>
            {oneTimeCreds.voicemailPin ? (
              <div className="flex items-center justify-between rounded-md border border-border bg-subtle px-3 py-2">
                <div>
                  <p className="text-[11px] text-ink-muted">Voicemail PIN (*97)</p>
                  <p className="font-mono font-semibold text-ink">{oneTimeCreds.voicemailPin}</p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => copyText("voicemail PIN", oneTimeCreds.voicemailPin!)}
                >
                  <Copy className="h-3.5 w-3.5" />
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>

      {/* Confirm Apply Dialog */}
      <ConfirmDialog
        open={applyConfirmOpen}
        onClose={() => setApplyConfirmOpen(false)}
        onConfirm={handleApply}
        title="Apply configuration to Asterisk?"
        description="Stages deterministic PJSIP, dialplan, and voicemail files, snapshots the previous known-good config, reloads res_pjsip.so / pbx_config.so / app_voicemail.so without restarting Asterisk, and automatically rolls back if verification fails."
        confirmLabel="Publish & Reload"
        loading={applying}
      />

      {/* Confirm Secret Rotation Dialog */}
      <ConfirmDialog
        open={rotateTarget !== null}
        onClose={() => setRotateTarget(null)}
        onConfirm={handleRotateSecret}
        title={`Rotate SIP secret for extension ${rotateTarget?.number ?? ""}?`}
        description="Generates a new 20-character SIP password. Once applied to Asterisk, existing SIP phones using the old password will need the new secret to re-register."
        confirmLabel="Rotate secret"
        loading={mutating}
      />

      {/* Confirm Delete Dialog */}
      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title={`Delete extension ${deleteTarget?.number ?? ""}?`}
        description="Deletion is blocked if this extension is assigned to any user or has an active call. After deleting, apply configuration to remove it from Asterisk."
        confirmLabel="Delete extension"
        destructive
        loading={mutating}
      />

      {/* Confirm Rollback Dialog */}
      <ConfirmDialog
        open={rollbackTarget !== null}
        onClose={() => setRollbackTarget(null)}
        onConfirm={handleRollback}
        title={`Rollback Asterisk to Revision #${rollbackTarget?.revisionNumber ?? ""}?`}
        description="Restores the archived configuration files from that revision and reloads PJSIP, dialplan, and voicemail modules."
        confirmLabel="Execute rollback"
        destructive
        loading={mutating}
      />
    </div>
  );
}
