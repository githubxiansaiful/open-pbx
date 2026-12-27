"use client";

import { useState, type FormEvent } from "react";
import { ArrowRight, GitBranch, Plus, RefreshCw, Trash2 } from "lucide-react";
import type { AgentConfigValidationDto } from "@/server/pbx-client";
import type { RouteDestinationKind } from "@/lib/routing-engine";
import {
  Badge,
  Button,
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
import {
  DestinationPicker,
  formatDestinationLabel,
  type DestinationCatalog,
} from "./destination-picker";

export interface InboundRouteRowDto {
  id: string;
  name: string;
  didPattern: string;
  trunkId: string | null;
  trunkName: string | null;
  priority: number;
  destinationType: RouteDestinationKind;
  destinationValue: string;
  fallbackType: RouteDestinationKind;
  fallbackValue: string | null;
  enabled: boolean;
  version: number;
}

export function InboundRoutesView({
  initialRoutes,
  catalog,
  trunks,
  initialValidation,
  initialAgentReachable,
  canWrite,
}: {
  initialRoutes: InboundRouteRowDto[];
  catalog: DestinationCatalog;
  trunks: Array<{ id: string; name: string }>;
  initialValidation: AgentConfigValidationDto | null;
  initialAgentReachable: boolean;
  canWrite: boolean;
}) {
  const { pushToast } = useToast();
  const [routes, setRoutes] = useState<InboundRouteRowDto[]>(initialRoutes);
  const [validation, setValidation] = useState<AgentConfigValidationDto | null>(initialValidation);
  const [agentReachable, setAgentReachable] = useState(initialAgentReachable);
  const [refreshing, setRefreshing] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [didPattern, setDidPattern] = useState("14165550101");
  const [trunkId, setTrunkId] = useState("");
  const [priority, setPriority] = useState("100");
  const [destinationType, setDestinationType] = useState<RouteDestinationKind>("EXTENSION");
  const [destinationValue, setDestinationValue] = useState(catalog.extensions[0]?.number ?? "101");
  const [fallbackType, setFallbackType] = useState<RouteDestinationKind>("VOICEMAIL");
  const [fallbackValue, setFallbackValue] = useState(catalog.extensions[0]?.number ?? "101");
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<InboundRouteRowDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  const reloadAll = async () => {
    setRefreshing(true);
    try {
      const [rRes, vRes] = await Promise.all([
        fetch("/api/v1/routes/inbound", { cache: "no-store" }),
        fetch("/api/v1/config/revisions", { cache: "no-store" }),
      ]);
      const rBody = (await rRes.json()) as { ok?: boolean; data?: { routes: InboundRouteRowDto[] } };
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

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/v1/routes/inbound", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          didPattern: didPattern.trim().toUpperCase(),
          trunkId: trunkId || null,
          priority: Number(priority),
          destinationType,
          destinationValue: destinationType === "HANGUP" ? "hangup" : destinationValue,
          fallbackType,
          fallbackValue: fallbackType === "HANGUP" ? null : fallbackValue,
          enabled: true,
        }),
      });
      const body = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !body.ok) {
        throw new Error(body.error?.message ?? "Failed to create inbound route.");
      }
      setCreateOpen(false);
      setName("");
      pushToast({
        variant: "success",
        title: "Inbound DID route saved",
        description: "Click Apply to Asterisk to activate inbound routing.",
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
      const res = await fetch(`/api/v1/routes/inbound/${deleteTarget.id}`, { method: "DELETE" });
      if (res.ok) {
        pushToast({ variant: "success", title: `Deleted inbound route '${deleteTarget.name}'` });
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
          <h1 className="text-xl font-semibold tracking-tight text-ink">Inbound Routes</h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Map incoming DID numbers to extensions or voicemail with explicit priority and fallback
            handling.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={reloadAll} disabled={refreshing}>
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          {canWrite ? (
            <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4" />
              New inbound route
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

      {routes.length === 0 ? (
        <EmptyState
          icon={<GitBranch className="h-5 w-5" />}
          title="No inbound DID routes configured"
          description="Unmapped inbound trunk calls are denied cleanly by default (Hangup cause 21). Add an exact DID mapping or an ANY catch-all route."
        />
      ) : (
        <TableContainer>
          <table className="w-full min-w-[740px] text-left text-xs">
            <thead className="border-b border-border bg-subtle/60 text-ink-secondary">
              <tr>
                <th className="px-4 py-3 font-medium">Priority</th>
                <th className="px-4 py-3 font-medium">Route Name</th>
                <th className="px-4 py-3 font-medium">DID Match</th>
                <th className="px-4 py-3 font-medium">Trunk Scope</th>
                <th className="px-4 py-3 font-medium">Primary → Fallback</th>
                {canWrite ? <th className="px-4 py-3 text-right font-medium">Actions</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {routes.map((r) => (
                <tr key={r.id} className="hover:bg-hover/60">
                  <td className="px-4 py-3 font-mono text-ink-secondary">{r.priority}</td>
                  <td className="px-4 py-3 font-medium text-ink">{r.name}</td>
                  <td className="px-4 py-3">
                    <Badge tone={r.didPattern === "ANY" ? "warn" : "accent"}>
                      {r.didPattern}
                    </Badge>
                  </td>
                  <td className="px-4 py-3 text-ink-secondary">{r.trunkName ?? "Any Trunk"}</td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                      <Badge tone="ok">
                        {formatDestinationLabel(r.destinationType, r.destinationValue, catalog)}
                      </Badge>
                      {r.destinationType === "EXTENSION" ? (
                        <>
                          <ArrowRight className="h-3 w-3 text-ink-muted" />
                          <Badge tone="neutral">
                            {formatDestinationLabel(r.fallbackType, r.fallbackValue, catalog)}
                          </Badge>
                        </>
                      ) : null}
                    </div>
                  </td>
                  {canWrite ? (
                    <td className="px-4 py-3 text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Delete inbound route ${r.name}`}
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
        title="Add inbound DID route"
        description="Exact DID matches always take precedence over ANY catch-all routes."
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateOpen(false)} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" form="in-route-form" variant="primary" disabled={submitting}>
              {submitting ? "Saving…" : "Save route"}
            </Button>
          </>
        }
      >
        <form id="in-route-form" onSubmit={handleCreate} className="space-y-3.5">
          {formError ? <ErrorState title="Validation error" description={formError} /> : null}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ir-name">Route Name</Label>
              <Input
                id="ir-name"
                required
                placeholder="Main GTA Reception"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label
                htmlFor="ir-did"
                tooltip="Exact numeric DID (e.g., 14165550101) or ANY for catch-all fallback."
              >
                DID Pattern
              </Label>
              <Input
                id="ir-did"
                required
                value={didPattern}
                onChange={(e) => setDidPattern(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ir-trunk">Trunk Scope</Label>
              <Select id="ir-trunk" value={trunkId} onChange={(e) => setTrunkId(e.target.value)}>
                <option value="">Any trunk</option>
                {trunks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ir-prio">Priority (lower runs first)</Label>
              <Input
                id="ir-prio"
                type="number"
                min={1}
                max={9999}
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
              />
            </div>
          </div>

          <DestinationPicker
            label="Primary Destination"
            type={destinationType}
            value={destinationValue}
            catalog={catalog}
            onChange={(t, v) => {
              setDestinationType(t);
              setDestinationValue(v);
            }}
          />

          {destinationType === "EXTENSION" ? (
            <DestinationPicker
              label="No-Answer / Busy Fallback Destination"
              type={fallbackType}
              value={fallbackValue}
              catalog={catalog}
              onChange={(t, v) => {
                setFallbackType(t);
                setFallbackValue(v);
              }}
            />
          ) : null}
        </form>
      </Modal>

      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title={`Delete inbound route '${deleteTarget?.name ?? ""}'?`}
        description="Apply configuration after deletion to remove this DID mapping from Asterisk."
        confirmLabel="Delete route"
        destructive
        loading={deleting}
      />
    </div>
  );
}
