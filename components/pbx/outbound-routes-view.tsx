"use client";

import { useState, type FormEvent } from "react";
import { Play, Plus, RefreshCw, Route, Trash2 } from "lucide-react";
import type { AgentConfigValidationDto } from "@/server/pbx-client";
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
  TableContainer,
} from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";
import { ConfigSyncBar } from "./config-sync-bar";

export interface OutboundRouteRowDto {
  id: string;
  name: string;
  priority: number;
  pattern: string;
  stripDigits: number;
  prependDigits: string;
  requiredPermission: "INTERNAL_ONLY" | "LOCAL" | "NATIONAL" | "INTERNATIONAL";
  callerIdOverride: string | null;
  primaryTrunkId: string;
  primaryTrunkName: string;
  primaryTrunkSlug: string;
  secondaryTrunkId: string | null;
  secondaryTrunkName: string | null;
  enabled: boolean;
  version: number;
}

export function OutboundRoutesView({
  initialRoutes,
  trunks,
  extensions,
  initialValidation,
  initialAgentReachable,
  canWrite,
}: {
  initialRoutes: OutboundRouteRowDto[];
  trunks: Array<{ id: string; name: string; slug: string }>;
  extensions: Array<{ number: string; displayName: string; outboundPermission: string }>;
  initialValidation: AgentConfigValidationDto | null;
  initialAgentReachable: boolean;
  canWrite: boolean;
}) {
  const { pushToast } = useToast();
  const [routes, setRoutes] = useState<OutboundRouteRowDto[]>(initialRoutes);
  const [validation, setValidation] = useState<AgentConfigValidationDto | null>(initialValidation);
  const [agentReachable, setAgentReachable] = useState(initialAgentReachable);
  const [refreshing, setRefreshing] = useState(false);

  // Simulator state
  const [simExt, setSimExt] = useState(extensions[0]?.number ?? "101");
  const [simDial, setSimDial] = useState("95551234");
  const [simResult, setSimResult] = useState<{
    allowed: boolean;
    reason: string;
    normalizedNumber: string | null;
    trunkSequence: string[];
  } | null>(null);
  const [simulating, setSimulating] = useState(false);

  // Create modal
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [priority, setPriority] = useState("100");
  const [pattern, setPattern] = useState("9555XXXX");
  const [stripDigits, setStripDigits] = useState("1");
  const [prependDigits, setPrependDigits] = useState("1416");
  const [requiredPermission, setRequiredPermission] = useState<
    "INTERNAL_ONLY" | "LOCAL" | "NATIONAL" | "INTERNATIONAL"
  >("LOCAL");
  const [primaryTrunkId, setPrimaryTrunkId] = useState(trunks[0]?.id ?? "");
  const [secondaryTrunkId, setSecondaryTrunkId] = useState("");
  const [callerIdOverride, setCallerIdOverride] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<OutboundRouteRowDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  const reloadAll = async () => {
    setRefreshing(true);
    try {
      const [rRes, vRes] = await Promise.all([
        fetch("/api/v1/routes/outbound", { cache: "no-store" }),
        fetch("/api/v1/config/revisions", { cache: "no-store" }),
      ]);
      const rBody = (await rRes.json()) as { ok?: boolean; data?: { routes: OutboundRouteRowDto[] } };
      const vBody = (await vRes.json()) as {
        ok?: boolean;
        data?: { agentReachable: boolean; validation: AgentConfigValidationDto | null };
      };
      if (rBody.ok && rBody.data) setRoutes(rBody.data.routes);
      if (vBody.ok && vBody.data) {
        setValidation(vBody.data.validation);
        setAgentReachable(vBody.data.agentReachable);
      }
    } finally {
      setRefreshing(false);
    }
  };

  const handleSimulate = async (e: FormEvent) => {
    e.preventDefault();
    setSimulating(true);
    try {
      const res = await fetch("/api/v1/routes/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ extensionNumber: simExt, dialedNumber: simDial.trim() }),
      });
      const body = (await res.json()) as {
        ok?: boolean;
        data?: {
          allowed: boolean;
          reason: string;
          normalizedNumber: string | null;
          trunkSequence: string[];
        };
      };
      if (body.ok && body.data) {
        setSimResult(body.data);
      }
    } finally {
      setSimulating(false);
    }
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/v1/routes/outbound", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          priority: Number(priority),
          pattern: pattern.trim().toUpperCase(),
          stripDigits: Number(stripDigits),
          prependDigits: prependDigits.trim(),
          requiredPermission,
          primaryTrunkId,
          secondaryTrunkId: secondaryTrunkId || null,
          callerIdOverride: callerIdOverride.trim() || null,
          enabled: true,
        }),
      });
      const body = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !body.ok) {
        throw new Error(body.error?.message ?? "Failed to create outbound route.");
      }
      setCreateOpen(false);
      setName("");
      pushToast({
        variant: "success",
        title: "Outbound route saved",
        description: "Apply configuration to activate allowlist routing in Asterisk.",
      });
      await reloadAll();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not save route.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/v1/routes/outbound/${deleteTarget.id}`, { method: "DELETE" });
      if (res.ok) {
        pushToast({ variant: "success", title: `Deleted outbound route '${deleteTarget.name}'` });
      }
      setDeleteTarget(null);
      await reloadAll();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Outbound Routes</h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Allowlisted dial patterns, digit normalization, trunk failover priority, and
            extension permission enforcement. External dialing is denied by default.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={reloadAll} disabled={refreshing}>
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          {canWrite ? (
            <Button
              variant="primary"
              size="sm"
              disabled={trunks.length === 0}
              onClick={() => setCreateOpen(true)}
            >
              <Plus className="h-4 w-4" />
              New outbound route
            </Button>
          ) : (
            <Badge tone="neutral">Read-only</Badge>
          )}
        </div>
      </div>

      <ConfigSyncBar
        agentReachable={agentReachable}
        validation={validation}
        canWrite={canWrite}
        onSynced={reloadAll}
      />

      {/* Interactive Deterministic Route Simulator */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Deterministic Route Simulator</CardTitle>
            <CardDescription>
              Test how GTA PBX evaluates permission classes, pattern priority, and digit
              normalization without placing a real call.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <form
            onSubmit={handleSimulate}
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
          >
            <div className="w-full space-y-1.5 sm:w-56">
              <Label htmlFor="sim-ext">Calling Extension</Label>
              <Select
                id="sim-ext"
                value={simExt}
                onChange={(e) => setSimExt(e.target.value)}
              >
                {extensions.map((ext) => (
                  <option key={ext.number} value={ext.number}>
                    {ext.number} ({ext.outboundPermission})
                  </option>
                ))}
              </Select>
            </div>
            <div className="w-full space-y-1.5 sm:w-56">
              <Label htmlFor="sim-dial">Dialed Digits</Label>
              <Input
                id="sim-dial"
                value={simDial}
                onChange={(e) => setSimDial(e.target.value)}
                placeholder="95551234"
              />
            </div>
            <Button type="submit" variant="secondary" disabled={simulating}>
              <Play className="h-3.5 w-3.5" />
              {simulating ? "Simulating…" : "Simulate"}
            </Button>
          </form>

          {simResult ? (
            <div
              className={`mt-4 rounded-md border p-3 text-xs ${
                simResult.allowed
                  ? "border-emerald-500/25 bg-emerald-500/5"
                  : "border-amber-500/30 bg-amber-500/10"
              }`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={simResult.allowed ? "ok" : "warn"} dot>
                  {simResult.allowed ? "ALLOWED" : "DENIED"}
                </Badge>
                <span className="font-medium text-ink">{simResult.reason}</span>
              </div>
              {simResult.allowed ? (
                <p className="mt-1.5 font-mono text-[11px] text-ink-secondary">
                  Normalized: {simResult.normalizedNumber} · Trunk order:{" "}
                  {simResult.trunkSequence.map((s) => `trunk-${s}`).join(" → ")}
                </p>
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>

      {routes.length === 0 ? (
        <EmptyState
          icon={<Route className="h-5 w-5" />}
          title="No outbound routes configured (Default Deny active)"
          description={
            trunks.length === 0
              ? "Create a Simulated Local trunk first on the SIP Trunks page, then add an allowlisted outbound route."
              : "All external/trunk destinations are blocked by default until an explicit allowlisted pattern is configured."
          }
        />
      ) : (
        <TableContainer>
          <table className="w-full min-w-[780px] text-left text-xs">
            <thead className="border-b border-border bg-subtle/60 text-ink-secondary">
              <tr>
                <th className="px-4 py-3 font-medium">Priority</th>
                <th className="px-4 py-3 font-medium">Route Name</th>
                <th className="px-4 py-3 font-medium">Dial Pattern</th>
                <th className="px-4 py-3 font-medium">Normalization</th>
                <th className="px-4 py-3 font-medium">Min Permission</th>
                <th className="px-4 py-3 font-medium">Trunk Priority</th>
                {canWrite ? <th className="px-4 py-3 text-right font-medium">Actions</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {routes.map((r) => (
                <tr key={r.id} className="hover:bg-hover/60">
                  <td className="px-4 py-3 font-mono text-ink-secondary">{r.priority}</td>
                  <td className="px-4 py-3 font-medium text-ink">{r.name}</td>
                  <td className="px-4 py-3 font-mono font-semibold text-ink">{r.pattern}</td>
                  <td className="px-4 py-3 font-mono text-[11px] text-ink-secondary">
                    strip {r.stripDigits}
                    {r.prependDigits ? ` · prepend ${r.prependDigits}` : ""}
                  </td>
                  <td className="px-4 py-3">
                    <Badge tone="accent">{r.requiredPermission}</Badge>
                  </td>
                  <td className="px-4 py-3 text-ink-secondary">
                    {r.primaryTrunkName}
                    {r.secondaryTrunkName ? ` → ${r.secondaryTrunkName}` : ""}
                  </td>
                  {canWrite ? (
                    <td className="px-4 py-3 text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Delete outbound route ${r.name}`}
                        onClick={() => setDeleteTarget(r)}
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

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Add outbound route"
        description="Only extensions meeting or exceeding the required permission class can match this route."
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateOpen(false)} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" form="out-route-form" variant="primary" disabled={submitting}>
              {submitting ? "Saving…" : "Save route"}
            </Button>
          </>
        }
      >
        <form id="out-route-form" onSubmit={handleCreate} className="space-y-3.5">
          {formError ? <ErrorState title="Validation error" description={formError} /> : null}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="or-name">Route Name</Label>
              <Input
                id="or-name"
                required
                placeholder="Simulated Local Lab 555"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label
                htmlFor="or-pattern"
                tooltip="Asterisk safe dial pattern using digits, X (0-9), Z (1-9), N (2-9), and optional trailing dot."
              >
                Dial Pattern
              </Label>
              <Input
                id="or-pattern"
                required
                value={pattern}
                onChange={(e) => setPattern(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="or-prio">Priority</Label>
              <Input
                id="or-prio"
                type="number"
                min={1}
                max={9999}
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="or-strip">Strip Prefix Digits</Label>
              <Input
                id="or-strip"
                type="number"
                min={0}
                max={15}
                value={stripDigits}
                onChange={(e) => setStripDigits(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="or-prepend">Prepend Digits</Label>
              <Input
                id="or-prepend"
                value={prependDigits}
                onChange={(e) => setPrependDigits(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="or-perm">Required Permission Class</Label>
              <Select
                id="or-perm"
                value={requiredPermission}
                onChange={(e) =>
                  setRequiredPermission(
                    e.target.value as "INTERNAL_ONLY" | "LOCAL" | "NATIONAL" | "INTERNATIONAL",
                  )
                }
              >
                <option value="LOCAL">LOCAL</option>
                <option value="NATIONAL">NATIONAL</option>
                <option value="INTERNATIONAL">INTERNATIONAL</option>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="or-cid">Caller ID Override (optional)</Label>
              <Input
                id="or-cid"
                placeholder="Uses trunk policy if blank"
                value={callerIdOverride}
                onChange={(e) => setCallerIdOverride(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="or-t1">Primary Trunk</Label>
              <Select
                id="or-t1"
                value={primaryTrunkId}
                onChange={(e) => setPrimaryTrunkId(e.target.value)}
              >
                {trunks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="or-t2">Failover Trunk (optional)</Label>
              <Select
                id="or-t2"
                value={secondaryTrunkId}
                onChange={(e) => setSecondaryTrunkId(e.target.value)}
              >
                <option value="">None</option>
                {trunks
                  .filter((t) => t.id !== primaryTrunkId)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
              </Select>
            </div>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title={`Delete outbound route '${deleteTarget?.name ?? ""}'?`}
        description="Apply configuration after deletion to remove this outbound route from Asterisk."
        confirmLabel="Delete route"
        destructive
        loading={deleting}
      />
    </div>
  );
}
