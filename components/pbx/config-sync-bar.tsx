"use client";

import { useState } from "react";
import { AlertTriangle, CheckCircle2, ShieldCheck, UploadCloud } from "lucide-react";
import type { AgentConfigValidationDto } from "@/server/pbx-client";
import { Button, ConfirmDialog } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";

export function ConfigSyncBar({
  agentReachable,
  validation,
  canWrite,
  onSynced,
}: {
  agentReachable: boolean;
  validation: AgentConfigValidationDto | null;
  canWrite: boolean;
  onSynced: () => Promise<void> | void;
}) {
  const { pushToast } = useToast();
  const [validating, setValidating] = useState(false);
  const [applying, setApplying] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const hasPending = Boolean(validation?.hasPendingChanges);

  const handleValidate = async () => {
    setValidating(true);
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
      pushToast({
        variant: body.data.valid ? "success" : "error",
        title: body.data.valid ? "Routing & PBX config valid" : "Validation errors found",
        description: body.data.valid
          ? `Ready to publish (${body.data.enabledExtensions.length} extension(s)).`
          : body.data.errors.join(" "),
      });
      await onSynced();
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Validation failed",
        description: err instanceof Error ? err.message : "Could not validate config",
      });
    } finally {
      setValidating(false);
    }
  };

  const handleApply = async () => {
    setApplying(true);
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
        throw new Error(body.error?.message ?? "Apply failed and rolled back.");
      }
      setConfirmOpen(false);
      pushToast({
        variant: "success",
        title: `Applied Revision #${body.data?.revision?.revisionNumber ?? ""}`,
        description: "Asterisk PJSIP, inbound/outbound dialplan, and voicemail reloaded.",
      });
      await onSynced();
    } catch (err) {
      setConfirmOpen(false);
      pushToast({
        variant: "error",
        title: "Config apply failed",
        description: err instanceof Error ? err.message : "Apply rolled back",
      });
      await onSynced();
    } finally {
      setApplying(false);
    }
  };

  return (
    <>
      <div
        className={`flex flex-col gap-3 rounded-lg border p-3.5 sm:flex-row sm:items-center sm:justify-between ${
          !agentReachable
            ? "border-red-500/30 bg-red-500/5"
            : hasPending
              ? "border-amber-500/30 bg-amber-500/10"
              : "border-emerald-500/25 bg-emerald-500/5"
        }`}
      >
        <div className="flex items-start gap-2.5 text-xs">
          {!agentReachable ? (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
          ) : hasPending ? (
            <UploadCloud className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          ) : (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
          )}
          <div>
            <p className="font-medium text-ink">
              {!agentReachable
                ? "PBX Agent Offline — changes saved in database but cannot apply to Asterisk"
                : hasPending
                  ? "Unapplied routing/trunk changes pending publish to Asterisk"
                  : `Asterisk config synchronized (Revision #${validation?.appliedRevisionNumber ?? "—"})`}
            </p>
            <p className="mt-0.5 text-ink-secondary">
              {validation
                ? `Desired ${validation.desiredHash?.slice(0, 10) ?? "—"} · Applied ${validation.appliedHash?.slice(0, 10) ?? "none"}`
                : "Start services/pbx-agent to validate and publish."}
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
              onClick={() => setConfirmOpen(true)}
              disabled={applying}
            >
              <UploadCloud className="h-3.5 w-3.5" />
              {applying ? "Applying…" : "Apply to Asterisk"}
            </Button>
          </div>
        ) : null}
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={handleApply}
        title="Publish routing & trunk configuration to Asterisk?"
        description="Generates deterministic PJSIP trunk, inbound DID, and permission-scoped outbound dialplan files, reloads modules without restarting Asterisk, and rolls back automatically on failure."
        confirmLabel="Publish & Reload"
        loading={applying}
      />
    </>
  );
}
