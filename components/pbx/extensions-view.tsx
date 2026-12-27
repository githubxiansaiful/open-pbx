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
  webrtcSecretVersion: number;
  webrtcEnabled: boolean;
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

type CredentialSyncStatus =
  | "APPLIED"
  | "PENDING_APPLY"
  | "APPLY_ROLLED_BACK"
  | "EXTENSION_DISABLED";

interface OneTimeCreds {
  scope: "sip" | "webrtc" | "create";
  sipUsername: string;
  sipSecret: string;
  webrtcUsername?: string | null;
  webrtcSecret?: string | null;
  voicemailPin?: string | null;
  sipPort: number;
  reason: string;
  syncStatus: CredentialSyncStatus;
  appliedToAsterisk: boolean;
  appliedRevisionNumber: number | null;
  applyError: string | null;
}

interface DeployFeedback {
  state: "running" | "succeeded" | "rolled_back" | "failed";
  message: string;
  revisionNumber?: number | null;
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
  const [webrtcEnabled, setWebrtcEnabled] = useState(true);
  const [enabled, setEnabled] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // One-time credentials reveal modal
  const [oneTimeCreds, setOneTimeCreds] = useState<OneTimeCreds | null>(null);

  // Confirmation dialogs & deploy progress state
  const [applyConfirmOpen, setApplyConfirmOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const [deployFeedback, setDeployFeedback] = useState<DeployFeedback | null>(null);
  const [validating, setValidating] = useState(false);
  const [rotateTarget, setRotateTarget] = useState<ExtensionRowDto | null>(null);
  const [rotateScope, setRotateScope] = useState<"sip" | "webrtc">("sip");
  const [rotateApplyNow, setRotateApplyNow] = useState(true);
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
    setWebrtcEnabled(true);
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
    setWebrtcEnabled(ext.webrtcEnabled);
    setEnabled(ext.enabled);
    setFormError(null);
    setFormOpen(true);
  };

  const openRotateModal = (ext: ExtensionRowDto) => {
    setRotateTarget(ext);
    setRotateScope("sip");
    setRotateApplyNow(agentReachable && ext.enabled);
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
            webrtcEnabled,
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
          variant: "info",
          title: `Extension ${editing.number} saved as pending draft`,
          description: "Click Apply Changes to Asterisk to activate these updates.",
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
            webrtcEnabled,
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
              webrtcUsername?: string | null;
              webrtcSecret?: string | null;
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
          scope: "create",
          ...body.data.oneTimeCredentials,
          reason: `Extension ${body.data.extension.number} created`,
          syncStatus: body.data.extension.enabled ? "PENDING_APPLY" : "EXTENSION_DISABLED",
          appliedToAsterisk: false,
          appliedRevisionNumber: null,
          applyError: null,
        });
        pushToast({
          variant: "info",
          title: `Extension ${body.data.extension.number} created (pending apply)`,
          description: "Save the one-time credentials and click Apply Changes to Asterisk to activate.",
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

  const handleApply = async (fromCredentialsModal = false) => {
    setApplying(true);
    setError(null);
    setDeployFeedback({
      state: "running",
      message: "Staging files, reloading PJSIP/dialplan/voicemail, and verifying Asterisk runtime auth…",
    });
    try {
      const res = await fetch("/api/v1/config/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const body = (await res.json()) as {
        ok?: boolean;
        data?: {
          revision?: { revisionNumber?: number };
          verifiedAuths?: string[];
          rolledBack?: boolean;
        };
        error?: {
          message?: string;
          details?: { result?: { rolledBack?: boolean } };
        };
      };
      if (!res.ok || !body.ok) {
        const rolledBack = Boolean(body.error?.details?.result?.rolledBack || res.status === 422);
        const msg = body.error?.message ?? "Apply failed and was automatically rolled back.";
        setDeployFeedback({
          state: rolledBack ? "rolled_back" : "failed",
          message: msg,
        });
        if (fromCredentialsModal) {
          setOneTimeCreds((prev) =>
            prev
              ? {
                  ...prev,
                  syncStatus: rolledBack ? "APPLY_ROLLED_BACK" : "PENDING_APPLY",
                  appliedToAsterisk: false,
                  applyError: msg,
                }
              : null,
          );
        }
        throw new Error(msg);
      }

      const revNum = body.data?.revision?.revisionNumber ?? null;
      const authCount = body.data?.verifiedAuths?.length ?? 0;
      setApplyConfirmOpen(false);
      setDeployFeedback({
        state: "succeeded",
        revisionNumber: revNum,
        message: `Applied Revision #${revNum ?? "—"} and verified ${authCount > 0 ? `${authCount} runtime PJSIP auth object(s)` : "Asterisk runtime state"}.`,
      });
      if (fromCredentialsModal) {
        setOneTimeCreds((prev) =>
          prev
            ? {
                ...prev,
                syncStatus: "APPLIED",
                appliedToAsterisk: true,
                appliedRevisionNumber: revNum,
                applyError: null,
              }
            : null,
        );
      }
      pushToast({
        variant: "success",
        title: `Configuration applied & verified (Rev #${revNum ?? ""})`,
        description: "Asterisk PJSIP endpoints and runtime auth credentials reloaded and verified.",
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
    if (rotateApplyNow && rotateTarget.enabled) {
      setDeployFeedback({
        state: "running",
        message: `Rotating ${rotateScope === "webrtc" ? "WebRTC" : "SIP"} secret for ${rotateTarget.number}, reloading PJSIP, and verifying runtime auth…`,
      });
    }
    try {
      const res = await fetch(`/api/v1/extensions/${rotateTarget.id}/rotate-secret`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scope: rotateScope,
          applyNow: rotateApplyNow && rotateTarget.enabled,
        }),
      });
      const body = (await res.json()) as {
        ok?: boolean;
        data?: {
          scope: "sip" | "webrtc";
          syncStatus: CredentialSyncStatus;
          appliedToAsterisk: boolean;
          appliedRevisionNumber: number | null;
          applyError: string | null;
          oneTimeCredentials: { sipUsername: string; sipSecret: string; sipPort: number };
        };
        error?: { message?: string };
      };
      if (!res.ok || !body.ok || !body.data) {
        throw new Error(body.error?.message ?? "Failed to rotate credential.");
      }

      const d = body.data;
      const scopeLabel = d.scope === "webrtc" ? "WebRTC" : "SIP";
      setOneTimeCreds({
        scope: d.scope,
        ...d.oneTimeCredentials,
        reason: `Rotated ${scopeLabel} secret for extension ${rotateTarget.number}`,
        syncStatus: d.syncStatus,
        appliedToAsterisk: d.appliedToAsterisk,
        appliedRevisionNumber: d.appliedRevisionNumber,
        applyError: d.applyError,
      });

      if (d.appliedToAsterisk) {
        setDeployFeedback({
          state: "succeeded",
          revisionNumber: d.appliedRevisionNumber,
          message: `Rotated ${scopeLabel} secret for ${rotateTarget.number}, applied Revision #${d.appliedRevisionNumber ?? "—"}, and verified Asterisk runtime auth.`,
        });
        pushToast({
          variant: "success",
          title: `${scopeLabel} secret active in Asterisk (Rev #${d.appliedRevisionNumber ?? ""})`,
          description: `Extension ${rotateTarget.number} runtime auth verified. Ready to register with the new password.`,
        });
      } else if (d.syncStatus === "APPLY_ROLLED_BACK") {
        setDeployFeedback({
          state: "rolled_back",
          message: d.applyError ?? "Asterisk apply failed and was automatically rolled back.",
        });
        pushToast({
          variant: "error",
          title: `Credential saved, but Asterisk apply rolled back`,
          description: d.applyError ?? "Asterisk is still using the previous password.",
        });
      } else {
        setDeployFeedback(null);
        pushToast({
          variant: "info",
          title: `${scopeLabel} secret rotated (pending apply)`,
          description: "Not yet active in Asterisk. Click Apply Changes to Asterisk to activate.",
        });
      }

      setRotateTarget(null);
      await reloadAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not rotate secret";
      setDeployFeedback({ state: "failed", message: msg });
      pushToast({
        variant: "error",
        title: "Rotation failed",
        description: msg,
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
              {applying ? "Applying…" : hasPending ? "Apply Changes to Asterisk" : "Re-Apply to Asterisk"}
            </Button>
          </div>
        ) : null}
      </div>

      {deployFeedback ? (
        <div
          role="status"
          className={`flex items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-xs ${
            deployFeedback.state === "running"
              ? "border-blue-500/30 bg-blue-500/10 text-ink"
              : deployFeedback.state === "succeeded"
                ? "border-emerald-500/30 bg-emerald-500/10 text-ink"
                : "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300"
          }`}
        >
          <div className="flex items-center gap-2">
            {deployFeedback.state === "running" ? (
              <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-600 dark:text-blue-400" />
            ) : deployFeedback.state === "succeeded" ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-600 dark:text-red-400" />
            )}
            <span>{deployFeedback.message}</span>
          </div>
          {deployFeedback.state !== "running" ? (
            <button
              type="button"
              onClick={() => setDeployFeedback(null)}
              className="text-[11px] font-medium underline opacity-75 hover:opacity-100"
            >
              Dismiss
            </button>
          ) : null}
        </div>
      ) : null}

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
                    <div>SIP v{ext.secretVersion} (encrypted)</div>
                    {ext.webrtcEnabled ? (
                      <div className="text-[10px] opacity-80">
                        WebRTC v{ext.webrtcSecretVersion} (encrypted)
                      </div>
                    ) : (
                      <div className="text-[10px] opacity-60">WebRTC off</div>
                    )}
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
                          onClick={() => openRotateModal(ext)}
                          aria-label={`Rotate credentials for extension ${ext.number}`}
                          title="Rotate SIP or WebRTC secret"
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
              <Label htmlFor="ext-webrtc-toggle">Enable Browser WebRTC Softphone</Label>
              <p className="mt-0.5 text-[11px] text-ink-secondary">
                Provisions an isolated `-webrtc` PJSIP endpoint with its own separate encrypted credential.
              </p>
            </div>
            <Switch
              id="ext-webrtc-toggle"
              ariaLabel="Enable Browser WebRTC Softphone"
              checked={webrtcEnabled}
              onCheckedChange={setWebrtcEnabled}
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

      {/* One-time Credentials Modal */}
      <Modal
        open={oneTimeCreds !== null}
        onClose={() => setOneTimeCreds(null)}
        title={oneTimeCreds?.reason ?? "One-time Credentials"}
        description="Save these credentials now. Secrets are stored encrypted and are never displayed again in list views."
        footer={
          <div className="flex flex-wrap items-center justify-end gap-2">
            {oneTimeCreds &&
            !oneTimeCreds.appliedToAsterisk &&
            oneTimeCreds.syncStatus !== "EXTENSION_DISABLED" &&
            canWrite &&
            agentReachable ? (
              <Button
                variant="primary"
                onClick={() => void handleApply(true)}
                disabled={applying}
              >
                <UploadCloud className="h-3.5 w-3.5" />
                {applying
                  ? "Applying & verifying…"
                  : oneTimeCreds.syncStatus === "APPLY_ROLLED_BACK"
                    ? "Retry Apply to Asterisk"
                    : "Apply Changes to Asterisk"}
              </Button>
            ) : null}
            <Button
              variant={oneTimeCreds?.appliedToAsterisk ? "primary" : "outline"}
              onClick={() => setOneTimeCreds(null)}
              disabled={applying}
            >
              I have saved these credentials
            </Button>
          </div>
        }
      >
        {oneTimeCreds ? (
          <div className="space-y-3 text-xs">
            {/* Explicit Asterisk Activation Status Banner */}
            {oneTimeCreds.appliedToAsterisk ? (
              <div className="flex items-start gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 p-3 text-emerald-900 dark:text-emerald-200">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <div>
                  <p className="font-semibold">
                    Active &amp; Verified in Asterisk (Revision #{oneTimeCreds.appliedRevisionNumber ?? "—"})
                  </p>
                  <p className="mt-0.5 text-[11px] opacity-90">
                    PJSIP reloaded without restarting Asterisk and runtime authentication was verified. You can register your SIP client immediately.
                  </p>
                </div>
              </div>
            ) : oneTimeCreds.syncStatus === "APPLY_ROLLED_BACK" ? (
              <div className="flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 p-3 text-red-900 dark:text-red-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
                <div>
                  <p className="font-semibold">Apply Failed — Asterisk Automatically Rolled Back</p>
                  <p className="mt-0.5 text-[11px] opacity-90">
                    {oneTimeCreds.applyError ??
                      "The new password is saved in PostgreSQL, but Asterisk is still using the previous configuration."}
                  </p>
                </div>
              </div>
            ) : oneTimeCreds.syncStatus === "EXTENSION_DISABLED" ? (
              <div className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-amber-950 dark:text-amber-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <div>
                  <p className="font-semibold">Extension Disabled — Not Active in Asterisk</p>
                  <p className="mt-0.5 text-[11px] opacity-90">
                    {oneTimeCreds.applyError ??
                      "Enable this extension and click Apply Changes to Asterisk before attempting SIP registration."}
                  </p>
                </div>
              </div>
            ) : (
              <div className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-amber-950 dark:text-amber-200">
                <UploadCloud className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <div>
                  <p className="font-semibold">Pending Apply — Not Yet Active in Asterisk</p>
                  <p className="mt-0.5 text-[11px] opacity-90">
                    {oneTimeCreds.applyError ??
                      "This password is saved in PostgreSQL only. Click Apply Changes to Asterisk below before testing SIP registration."}
                  </p>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between rounded-md border border-border bg-subtle px-3 py-2">
              <div>
                <p className="text-[11px] text-ink-muted">
                  {oneTimeCreds.scope === "webrtc"
                    ? "WebRTC Username"
                    : "SIP Username / Server Port"}
                </p>
                <p className="font-mono font-semibold text-ink">
                  {oneTimeCreds.scope === "webrtc"
                    ? oneTimeCreds.sipUsername
                    : `${oneTimeCreds.sipUsername} (UDP :${oneTimeCreds.sipPort})`}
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
                <p className="text-[11px] text-ink-muted">
                  {oneTimeCreds.scope === "webrtc"
                    ? "WebRTC Password (One-time display)"
                    : "SIP Password (One-time display)"}
                </p>
                <p className="truncate font-mono font-semibold text-ink">
                  {oneTimeCreds.sipSecret}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  copyText(
                    oneTimeCreds.scope === "webrtc" ? "WebRTC secret" : "SIP secret",
                    oneTimeCreds.sipSecret,
                  )
                }
              >
                <Copy className="h-3.5 w-3.5" />
              </Button>
            </div>
            {oneTimeCreds.webrtcUsername && oneTimeCreds.webrtcSecret ? (
              <div className="flex items-center justify-between rounded-md border border-border bg-subtle px-3 py-2">
                <div className="min-w-0">
                  <p className="text-[11px] text-ink-muted">
                    Browser WebRTC Credential ({oneTimeCreds.webrtcUsername})
                  </p>
                  <p className="truncate font-mono font-semibold text-ink">
                    {oneTimeCreds.webrtcSecret}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => copyText("WebRTC secret", oneTimeCreds.webrtcSecret!)}
                >
                  <Copy className="h-3.5 w-3.5" />
                </Button>
              </div>
            ) : null}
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
        onConfirm={() => void handleApply(false)}
        title="Apply configuration to Asterisk?"
        description="Stages deterministic PJSIP, dialplan, and voicemail files, snapshots the previous known-good config, reloads res_pjsip.so / pbx_config.so / app_voicemail.so / app_queue.so without restarting Asterisk, verifies runtime endpoints and auth credentials, and automatically rolls back if verification fails."
        confirmLabel="Publish & Verify"
        loading={applying}
      />

      {/* Rotate SIP / WebRTC Credential Modal */}
      <Modal
        open={rotateTarget !== null}
        onClose={() => (mutating ? undefined : setRotateTarget(null))}
        title={`Rotate credentials for extension ${rotateTarget?.number ?? ""}`}
        description="Regular SIP (MicroSIP / desk phones) and Browser WebRTC credentials are isolated and rotated independently."
        footer={
          <>
            <Button variant="outline" onClick={() => setRotateTarget(null)} disabled={mutating}>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => void handleRotateSecret()} disabled={mutating}>
              <KeyRound className="h-3.5 w-3.5" />
              {mutating
                ? rotateApplyNow && rotateTarget?.enabled
                  ? "Rotating & verifying…"
                  : "Rotating…"
                : rotateApplyNow && rotateTarget?.enabled
                  ? `Rotate & Apply ${rotateScope === "webrtc" ? "WebRTC" : "SIP"} Secret`
                  : `Rotate ${rotateScope === "webrtc" ? "WebRTC" : "SIP"} Draft`}
            </Button>
          </>
        }
      >
        {rotateTarget ? (
          <div className="space-y-3 text-xs">
            <div className="space-y-2">
              <p className="font-medium text-ink">Select credential to rotate</p>
              <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border p-3 hover:bg-hover/60">
                <input
                  type="radio"
                  name="rotate-scope"
                  value="sip"
                  checked={rotateScope === "sip"}
                  onChange={() => setRotateScope("sip")}
                  className="mt-0.5"
                />
                <div>
                  <p className="font-medium text-ink">
                    Regular SIP Secret (<span className="font-mono">{rotateTarget.sipUsername}</span> · v{rotateTarget.secretVersion})
                  </p>
                  <p className="mt-0.5 text-[11px] text-ink-secondary">
                    Used by MicroSIP, Zoiper, and desk phones. Does not affect Browser WebRTC credentials.
                  </p>
                </div>
              </label>

              <label
                className={`flex items-start gap-2.5 rounded-md border border-border p-3 ${
                  rotateTarget.webrtcEnabled
                    ? "cursor-pointer hover:bg-hover/60"
                    : "cursor-not-allowed opacity-55"
                }`}
              >
                <input
                  type="radio"
                  name="rotate-scope"
                  value="webrtc"
                  checked={rotateScope === "webrtc"}
                  disabled={!rotateTarget.webrtcEnabled}
                  onChange={() => setRotateScope("webrtc")}
                  className="mt-0.5"
                />
                <div>
                  <p className="font-medium text-ink">
                    Browser WebRTC Secret (<span className="font-mono">{rotateTarget.sipUsername}-webrtc</span> · v{rotateTarget.webrtcSecretVersion})
                  </p>
                  <p className="mt-0.5 text-[11px] text-ink-secondary">
                    {rotateTarget.webrtcEnabled
                      ? "Used by the in-browser softphone over WSS. Does not affect MicroSIP or desk phones."
                      : "WebRTC is disabled on this extension."}
                  </p>
                </div>
              </label>
            </div>

            <div className="flex items-center justify-between rounded-md border border-border bg-subtle/60 p-3">
              <div>
                <Label htmlFor="rotate-apply-now">Apply &amp; verify in Asterisk immediately</Label>
                <p className="mt-0.5 text-[11px] text-ink-secondary">
                  {!rotateTarget.enabled
                    ? "Extension is disabled; credential will be saved as draft only."
                    : !agentReachable
                      ? "PBX Agent is offline; credential will be saved as pending draft."
                      : "Reloads PJSIP without restarting Asterisk and verifies the new auth password in memory."}
                </p>
              </div>
              <Switch
                id="rotate-apply-now"
                ariaLabel="Apply and verify in Asterisk immediately"
                checked={rotateApplyNow && agentReachable && rotateTarget.enabled}
                disabled={!agentReachable || !rotateTarget.enabled}
                onCheckedChange={setRotateApplyNow}
              />
            </div>
          </div>
        ) : null}
      </Modal>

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
