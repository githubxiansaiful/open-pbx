"use client";

import { useState, type FormEvent } from "react";
import { Edit3, Headphones, Plus, RefreshCw, Trash2 } from "lucide-react";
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

export interface QueueMemberDto {
  extensionNumber: string;
  penalty: number;
  paused: boolean;
}

export interface QueueDto {
  id: string;
  name: string;
  slug: string;
  strategy: "RINGALL" | "LEASTRECENT" | "FEWESTCALLS" | "RRMEMORY" | "LINEAR";
  timeoutSeconds: number;
  maxWaitSeconds: number;
  maxCallers: number;
  wrapupTimeSeconds: number;
  joinEmpty: boolean;
  members: QueueMemberDto[];
  overflowType: RouteDestinationKind;
  overflowValue: string | null;
  enabled: boolean;
  version: number;
}

const STRATEGY_LABELS: Record<QueueDto["strategy"], string> = {
  RINGALL: "Ring All",
  LEASTRECENT: "Least Recent",
  FEWESTCALLS: "Fewest Calls",
  RRMEMORY: "Round Robin Memory",
  LINEAR: "Linear Order",
};

export function QueuesView({
  initialQueues,
  catalog,
  initialValidation,
  initialAgentReachable,
  canWrite,
}: {
  initialQueues: QueueDto[];
  catalog: DestinationCatalog;
  initialValidation: AgentConfigValidationDto | null;
  initialAgentReachable: boolean;
  canWrite: boolean;
}) {
  const { pushToast } = useToast();
  const [queues, setQueues] = useState<QueueDto[]>(initialQueues);
  const [validation, setValidation] = useState<AgentConfigValidationDto | null>(initialValidation);
  const [agentReachable, setAgentReachable] = useState(initialAgentReachable);
  const [refreshing, setRefreshing] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<QueueDto | null>(null);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [strategy, setStrategy] = useState<QueueDto["strategy"]>("RRMEMORY");
  const [timeoutSeconds, setTimeoutSeconds] = useState("15");
  const [maxWaitSeconds, setMaxWaitSeconds] = useState("30");
  const [maxCallers, setMaxCallers] = useState("10");
  const [wrapupTimeSeconds, setWrapupTimeSeconds] = useState("0");
  const [joinEmpty, setJoinEmpty] = useState(false);
  const [members, setMembers] = useState<QueueMemberDto[]>([]);
  const [overflowType, setOverflowType] = useState<RouteDestinationKind>("VOICEMAIL");
  const [overflowValue, setOverflowValue] = useState(catalog.extensions[0]?.number ?? "101");
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<QueueDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  const reloadAll = async () => {
    setRefreshing(true);
    try {
      const [qRes, vRes] = await Promise.all([
        fetch("/api/v1/queues", { cache: "no-store" }),
        fetch("/api/v1/config/revisions", { cache: "no-store" }),
      ]);
      const qBody = (await qRes.json()) as { ok?: boolean; data?: { queues: QueueDto[] } };
      const vBody = (await vRes.json()) as {
        ok?: boolean;
        data?: { agentReachable: boolean; validation: AgentConfigValidationDto | null };
      };
      if (qBody.ok && qBody.data) setQueues(qBody.data.queues);
      if (vBody.ok && vBody.data) {
        setValidation(vBody.data.validation);
        setAgentReachable(vBody.data.agentReachable);
      }
    } finally {
      setRefreshing(false);
    }
  };

  const openCreate = () => {
    setEditing(null);
    setName("");
    setSlug("");
    setStrategy("RRMEMORY");
    setTimeoutSeconds("15");
    setMaxWaitSeconds("30");
    setMaxCallers("10");
    setWrapupTimeSeconds("0");
    setJoinEmpty(false);
    setMembers(
      catalog.extensions.slice(0, 1).map((e) => ({
        extensionNumber: e.number,
        penalty: 0,
        paused: false,
      })),
    );
    setOverflowType("VOICEMAIL");
    setOverflowValue(catalog.extensions[0]?.number ?? "101");
    setFormError(null);
    setModalOpen(true);
  };

  const openEdit = (q: QueueDto) => {
    setEditing(q);
    setName(q.name);
    setSlug(q.slug);
    setStrategy(q.strategy);
    setTimeoutSeconds(String(q.timeoutSeconds));
    setMaxWaitSeconds(String(q.maxWaitSeconds));
    setMaxCallers(String(q.maxCallers));
    setWrapupTimeSeconds(String(q.wrapupTimeSeconds));
    setJoinEmpty(q.joinEmpty);
    setMembers(q.members.map((m) => ({ ...m })));
    setOverflowType(q.overflowType);
    setOverflowValue(q.overflowValue ?? "hangup");
    setFormError(null);
    setModalOpen(true);
  };

  const toggleAgent = (extNum: string) => {
    setMembers((prev) => {
      const exists = prev.find((m) => m.extensionNumber === extNum);
      if (exists) return prev.filter((m) => m.extensionNumber !== extNum);
      return [...prev, { extensionNumber: extNum, penalty: 0, paused: false }];
    });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      const payload = {
        name: name.trim(),
        ...(editing ? { version: editing.version } : { slug: slug.trim().toLowerCase() }),
        strategy,
        timeoutSeconds: Number(timeoutSeconds),
        maxWaitSeconds: Number(maxWaitSeconds),
        maxCallers: Number(maxCallers),
        wrapupTimeSeconds: Number(wrapupTimeSeconds),
        joinEmpty,
        members,
        overflowType,
        overflowValue: overflowType === "HANGUP" ? null : overflowValue,
        enabled: true,
      };
      const url = editing ? `/api/v1/queues/${editing.id}` : "/api/v1/queues";
      const res = await fetch(url, {
        method: editing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !body.ok) {
        throw new Error(body.error?.message ?? "Failed to save queue.");
      }
      setModalOpen(false);
      pushToast({
        variant: "success",
        title: editing ? `Updated Queue "${name}"` : `Created Queue "${name}"`,
        description: "Click Apply to Asterisk to reload app_queue and dialplan.",
      });
      await reloadAll();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not save queue.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/v1/queues/${deleteTarget.id}`, { method: "DELETE" });
      const body = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !body.ok) {
        throw new Error(body.error?.message ?? "Delete blocked.");
      }
      pushToast({ variant: "success", title: `Deleted Queue "${deleteTarget.name}"` });
      setDeleteTarget(null);
      await reloadAll();
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Delete blocked",
        description: err instanceof Error ? err.message : "Delete failed",
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Call Queues</h1>
          <p className="mt-0.5 text-sm text-ink-secondary">
            Manage Asterisk ACD queues, agent penalties, max wait thresholds, join-empty rules, and overflow destinations.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={reloadAll} disabled={refreshing}>
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          {canWrite ? (
            <Button size="sm" onClick={openCreate}>
              <Plus className="h-4 w-4" />
              New Queue
            </Button>
          ) : null}
        </div>
      </div>

      <ConfigSyncBar
        agentReachable={agentReachable}
        validation={validation}
        canWrite={canWrite}
        onSynced={reloadAll}
      />

      {queues.length === 0 ? (
        <EmptyState
          icon={<Headphones className="h-5 w-5" />}
          title="No call queues configured"
          description="Create an ACD queue to hold callers for available agents with deterministic timeout and capacity overflow."
          action={
            canWrite ? (
              <Button size="sm" onClick={openCreate}>
                <Plus className="h-4 w-4" />
                Create Queue
              </Button>
            ) : undefined
          }
        />
      ) : (
        <TableContainer>
          <table className="w-full min-w-[760px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border bg-subtle/60 text-xs uppercase tracking-wider text-ink-muted">
                <th className="px-4 py-2.5 font-medium">Queue</th>
                <th className="px-4 py-2.5 font-medium">Strategy & Limits</th>
                <th className="px-4 py-2.5 font-medium">Agents</th>
                <th className="px-4 py-2.5 font-medium">Overflow Target</th>
                {canWrite ? <th className="px-4 py-2.5 text-right font-medium">Actions</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {queues.map((q) => (
                <tr key={q.id} className="hover:bg-hover/60">
                  <td className="px-4 py-3">
                    <div className="font-medium text-ink">{q.name}</div>
                    <div className="font-mono text-xs text-ink-muted">q-{q.slug}</div>
                  </td>
                  <td className="px-4 py-3 text-xs text-ink-secondary">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone="accent">{STRATEGY_LABELS[q.strategy]}</Badge>
                      <Badge tone={q.joinEmpty ? "neutral" : "warn"}>
                        {q.joinEmpty ? "Join Empty" : "Overflow if Empty"}
                      </Badge>
                    </div>
                    <div className="mt-1 text-ink-muted">
                      Max wait {q.maxWaitSeconds}s · Agent ring {q.timeoutSeconds}s · Max callers{" "}
                      {q.maxCallers === 0 ? "∞" : q.maxCallers}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    {q.members.length === 0 ? (
                      <span className="text-xs text-ink-muted">No agents</span>
                    ) : (
                      <div className="flex flex-wrap gap-1">
                        {q.members.map((m) => (
                          <span
                            key={m.extensionNumber}
                            className={`rounded border px-1.5 py-0.5 font-mono text-xs ${
                              m.paused
                                ? "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                                : "border-border bg-subtle text-ink"
                            }`}
                          >
                            {m.extensionNumber} (P{m.penalty}
                            {m.paused ? ", paused" : ""})
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs text-ink-secondary">
                    {formatDestinationLabel(q.overflowType, q.overflowValue, catalog)}
                  </td>
                  {canWrite ? (
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => openEdit(q)}
                          aria-label={`Edit ${q.name}`}
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setDeleteTarget(q)}
                          aria-label={`Delete ${q.name}`}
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

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? `Edit Queue — ${editing.name}` : "Create Call Queue"}
        description="Configure ACD queue strategy, agent penalties, wait timeout, and overflow routing."
        size="lg"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          {formError ? <ErrorState title="Validation error" description={formError} /> : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="q-name">Queue Name</Label>
              <Input
                id="q-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (!editing) {
                    setSlug(
                      e.target.value
                        .toLowerCase()
                        .replace(/[^a-z0-9]+/g, "-")
                        .replace(/^-|-$/g, "")
                        .slice(0, 24),
                    );
                  }
                }}
                placeholder="Support Queue"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="q-slug">Slug Identifier</Label>
              <Input
                id="q-slug"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                disabled={Boolean(editing)}
                placeholder="support-q"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="col-span-2 space-y-1.5">
              <Label htmlFor="q-strategy">Distribution Strategy</Label>
              <Select
                id="q-strategy"
                value={strategy}
                onChange={(e) => setStrategy(e.target.value as QueueDto["strategy"])}
              >
                <option value="RRMEMORY">Round Robin Memory</option>
                <option value="RINGALL">Ring All</option>
                <option value="LEASTRECENT">Least Recent</option>
                <option value="FEWESTCALLS">Fewest Calls</option>
                <option value="LINEAR">Linear</option>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="q-maxwait">Max Wait (s)</Label>
              <Input
                id="q-maxwait"
                type="number"
                min={3}
                max={600}
                value={maxWaitSeconds}
                onChange={(e) => setMaxWaitSeconds(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="q-timeout">Agent Ring (s)</Label>
              <Input
                id="q-timeout"
                type="number"
                min={5}
                max={120}
                value={timeoutSeconds}
                onChange={(e) => setTimeoutSeconds(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="q-maxcallers">Max Callers (0 = ∞)</Label>
              <Input
                id="q-maxcallers"
                type="number"
                min={0}
                max={200}
                value={maxCallers}
                onChange={(e) => setMaxCallers(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="q-wrapup">Wrap-up Time (s)</Label>
              <Input
                id="q-wrapup"
                type="number"
                min={0}
                max={120}
                value={wrapupTimeSeconds}
                onChange={(e) => setWrapupTimeSeconds(e.target.value)}
              />
            </div>
            <div className="col-span-2 flex items-end sm:col-span-1">
              <label className="flex h-9 cursor-pointer items-center gap-2 rounded-md border border-border bg-subtle/50 px-3 text-xs font-medium text-ink">
                <input
                  type="checkbox"
                  checked={joinEmpty}
                  onChange={(e) => setJoinEmpty(e.target.checked)}
                />
                Allow Join Empty
              </label>
            </div>
          </div>

          {/* Agents + Penalty + Paused editor */}
          <div className="space-y-2">
            <Label>Queue Agents</Label>
            <div className="flex flex-wrap gap-2">
              {catalog.extensions.map((ext) => {
                const active = members.some((m) => m.extensionNumber === ext.number);
                return (
                  <button
                    key={ext.number}
                    type="button"
                    onClick={() => toggleAgent(ext.number)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                      active
                        ? "border-ink bg-ink text-canvas"
                        : "border-border bg-card text-ink-secondary hover:bg-hover"
                    }`}
                  >
                    {ext.number} · {ext.displayName}
                  </button>
                );
              })}
            </div>
            {members.length > 0 ? (
              <div className="space-y-1.5 rounded-md border border-border bg-subtle/40 p-2.5">
                {members.map((m, idx) => (
                  <div
                    key={m.extensionNumber}
                    className="flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <span className="font-mono font-medium text-ink">Ext {m.extensionNumber}</span>
                    <div className="flex items-center gap-3">
                      <label className="flex items-center gap-1.5 text-ink-secondary">
                        Penalty
                        <Input
                          type="number"
                          min={0}
                          max={20}
                          value={m.penalty}
                          onChange={(e) => {
                            const next = [...members];
                            next[idx] = { ...m, penalty: Number(e.target.value) || 0 };
                            setMembers(next);
                          }}
                          className="h-7 w-16 text-xs"
                        />
                      </label>
                      <label className="flex cursor-pointer items-center gap-1.5 text-ink-secondary">
                        <input
                          type="checkbox"
                          checked={m.paused}
                          onChange={(e) => {
                            const next = [...members];
                            next[idx] = { ...m, paused: e.target.checked };
                            setMembers(next);
                          }}
                        />
                        Paused
                      </label>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          <DestinationPicker
            label="Overflow Destination (Timeout / Full / Empty)"
            type={overflowType}
            value={overflowValue}
            catalog={catalog}
            excludeNode={editing ? { type: "QUEUE", slug: editing.slug } : undefined}
            onChange={(t, v) => {
              setOverflowType(t);
              setOverflowValue(v);
            }}
          />

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? "Saving…" : editing ? "Save Queue" : "Create Queue"}
            </Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title={`Delete queue "${deleteTarget?.name ?? ""}"?`}
        description="Deletion is blocked if any Inbound Route, IVR, Ring Group, or Schedule still routes to this queue."
        confirmLabel="Delete Queue"
        destructive
        loading={deleting}
      />
    </div>
  );
}
