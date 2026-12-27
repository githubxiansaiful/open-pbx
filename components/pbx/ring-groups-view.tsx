"use client";

import { useState, type FormEvent } from "react";
import { Edit3, Plus, RefreshCw, Trash2, UsersRound } from "lucide-react";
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

export interface RingGroupDto {
  id: string;
  name: string;
  slug: string;
  strategy: "RINGALL" | "HUNT" | "MEMORYHUNT";
  ringTimeoutSeconds: number;
  members: string[];
  fallbackType: RouteDestinationKind;
  fallbackValue: string | null;
  enabled: boolean;
  version: number;
}

const STRATEGY_LABELS: Record<RingGroupDto["strategy"], string> = {
  RINGALL: "Ring All",
  HUNT: "Sequential Hunt",
  MEMORYHUNT: "Memory Hunt (Rotating)",
};

export function RingGroupsView({
  initialGroups,
  catalog,
  initialValidation,
  initialAgentReachable,
  canWrite,
}: {
  initialGroups: RingGroupDto[];
  catalog: DestinationCatalog;
  initialValidation: AgentConfigValidationDto | null;
  initialAgentReachable: boolean;
  canWrite: boolean;
}) {
  const { pushToast } = useToast();
  const [groups, setGroups] = useState<RingGroupDto[]>(initialGroups);
  const [validation, setValidation] = useState<AgentConfigValidationDto | null>(initialValidation);
  const [agentReachable, setAgentReachable] = useState(initialAgentReachable);
  const [refreshing, setRefreshing] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<RingGroupDto | null>(null);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [strategy, setStrategy] = useState<RingGroupDto["strategy"]>("RINGALL");
  const [ringTimeoutSeconds, setRingTimeoutSeconds] = useState("15");
  const [members, setMembers] = useState<string[]>([]);
  const [fallbackType, setFallbackType] = useState<RouteDestinationKind>("VOICEMAIL");
  const [fallbackValue, setFallbackValue] = useState(catalog.extensions[0]?.number ?? "101");
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<RingGroupDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  const reloadAll = async () => {
    setRefreshing(true);
    try {
      const [gRes, vRes] = await Promise.all([
        fetch("/api/v1/ring-groups", { cache: "no-store" }),
        fetch("/api/v1/config/revisions", { cache: "no-store" }),
      ]);
      const gBody = (await gRes.json()) as { ok?: boolean; data?: { ringGroups: RingGroupDto[] } };
      const vBody = (await vRes.json()) as {
        ok?: boolean;
        data?: { agentReachable: boolean; validation: AgentConfigValidationDto | null };
      };
      if (gBody.ok && gBody.data) setGroups(gBody.data.ringGroups);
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
    setStrategy("RINGALL");
    setRingTimeoutSeconds("15");
    setMembers(catalog.extensions.slice(0, 2).map((e) => e.number));
    setFallbackType("VOICEMAIL");
    setFallbackValue(catalog.extensions[0]?.number ?? "101");
    setFormError(null);
    setModalOpen(true);
  };

  const openEdit = (g: RingGroupDto) => {
    setEditing(g);
    setName(g.name);
    setSlug(g.slug);
    setStrategy(g.strategy);
    setRingTimeoutSeconds(String(g.ringTimeoutSeconds));
    setMembers([...g.members]);
    setFallbackType(g.fallbackType);
    setFallbackValue(g.fallbackValue ?? "hangup");
    setFormError(null);
    setModalOpen(true);
  };

  const toggleMember = (extNum: string) => {
    setMembers((prev) =>
      prev.includes(extNum) ? prev.filter((n) => n !== extNum) : [...prev, extNum],
    );
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (members.length === 0) {
      setFormError("Select at least one member extension.");
      return;
    }
    setFormError(null);
    setSubmitting(true);
    try {
      const payload = {
        name: name.trim(),
        ...(editing ? { version: editing.version } : { slug: slug.trim().toLowerCase() }),
        strategy,
        ringTimeoutSeconds: Number(ringTimeoutSeconds),
        members,
        fallbackType,
        fallbackValue: fallbackType === "HANGUP" ? null : fallbackValue,
        enabled: true,
      };
      const url = editing ? `/api/v1/ring-groups/${editing.id}` : "/api/v1/ring-groups";
      const res = await fetch(url, {
        method: editing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !body.ok) {
        throw new Error(body.error?.message ?? "Failed to save ring group.");
      }
      setModalOpen(false);
      pushToast({
        variant: "success",
        title: editing ? `Updated Ring Group "${name}"` : `Created Ring Group "${name}"`,
        description: "Click Apply to Asterisk to publish dialplan changes.",
      });
      await reloadAll();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not save ring group.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/v1/ring-groups/${deleteTarget.id}`, { method: "DELETE" });
      const body = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !body.ok) {
        throw new Error(body.error?.message ?? "Delete blocked.");
      }
      pushToast({ variant: "success", title: `Deleted Ring Group "${deleteTarget.name}"` });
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
          <h1 className="text-xl font-semibold tracking-tight text-ink">Ring Groups</h1>
          <p className="mt-0.5 text-sm text-ink-secondary">
            Distribute calls simultaneously or sequentially across extension teams with busy/no-answer fallback.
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
              New Ring Group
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

      {groups.length === 0 ? (
        <EmptyState
          icon={<UsersRound className="h-5 w-5" />}
          title="No ring groups configured"
          description="Create a ring group to ring multiple team extensions in parallel or hunt order before falling back."
          action={
            canWrite ? (
              <Button size="sm" onClick={openCreate}>
                <Plus className="h-4 w-4" />
                Create Ring Group
              </Button>
            ) : undefined
          }
        />
      ) : (
        <TableContainer>
          <table className="w-full min-w-[700px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border bg-subtle/60 text-xs uppercase tracking-wider text-ink-muted">
                <th className="px-4 py-2.5 font-medium">Ring Group</th>
                <th className="px-4 py-2.5 font-medium">Strategy</th>
                <th className="px-4 py-2.5 font-medium">Members</th>
                <th className="px-4 py-2.5 font-medium">Fallback</th>
                {canWrite ? <th className="px-4 py-2.5 text-right font-medium">Actions</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {groups.map((g) => (
                <tr key={g.id} className="hover:bg-hover/60">
                  <td className="px-4 py-3">
                    <div className="font-medium text-ink">{g.name}</div>
                    <div className="font-mono text-xs text-ink-muted">
                      ringgroup-{g.slug} · {g.ringTimeoutSeconds}s timeout
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <Badge tone="accent">{STRATEGY_LABELS[g.strategy]}</Badge>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1">
                      {g.members.map((m) => (
                        <span
                          key={m}
                          className="rounded border border-border bg-subtle px-1.5 py-0.5 font-mono text-xs text-ink"
                        >
                          {m}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs text-ink-secondary">
                    {formatDestinationLabel(g.fallbackType, g.fallbackValue, catalog)}
                  </td>
                  {canWrite ? (
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => openEdit(g)}
                          aria-label={`Edit ${g.name}`}
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setDeleteTarget(g)}
                          aria-label={`Delete ${g.name}`}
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
        title={editing ? `Edit Ring Group — ${editing.name}` : "Create Ring Group"}
        description="Choose ring strategy, member extensions, timeout, and busy/no-answer fallback destination."
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          {formError ? <ErrorState title="Validation error" description={formError} /> : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="rg-name">Group Name</Label>
              <Input
                id="rg-name"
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
                placeholder="Sales Desk"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rg-slug">Slug Identifier</Label>
              <Input
                id="rg-slug"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                disabled={Boolean(editing)}
                placeholder="sales-desk"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="rg-strategy">Ring Strategy</Label>
              <Select
                id="rg-strategy"
                value={strategy}
                onChange={(e) => setStrategy(e.target.value as RingGroupDto["strategy"])}
              >
                <option value="RINGALL">Ring All (simultaneous)</option>
                <option value="HUNT">Hunt (in order)</option>
                <option value="MEMORYHUNT">Memory Hunt (rotating start)</option>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rg-timeout">Ring Timeout (seconds)</Label>
              <Input
                id="rg-timeout"
                type="number"
                min={5}
                max={120}
                value={ringTimeoutSeconds}
                onChange={(e) => setRingTimeoutSeconds(e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Member Extensions (click to toggle in ring order)</Label>
            <div className="flex flex-wrap gap-2 rounded-md border border-border bg-subtle/40 p-2.5">
              {catalog.extensions.map((ext) => {
                const selected = members.includes(ext.number);
                return (
                  <button
                    key={ext.number}
                    type="button"
                    onClick={() => toggleMember(ext.number)}
                    className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      selected
                        ? "border-ink bg-ink text-canvas"
                        : "border-border bg-card text-ink-secondary hover:bg-hover"
                    }`}
                  >
                    {ext.number} · {ext.displayName}
                  </button>
                );
              })}
            </div>
          </div>

          <DestinationPicker
            label="Busy / No-Answer Fallback"
            type={fallbackType}
            value={fallbackValue}
            catalog={catalog}
            excludeNode={editing ? { type: "RING_GROUP", slug: editing.slug } : undefined}
            onChange={(t, v) => {
              setFallbackType(t);
              setFallbackValue(v);
            }}
          />

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? "Saving…" : editing ? "Save Group" : "Create Ring Group"}
            </Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title={`Delete ring group "${deleteTarget?.name ?? ""}"?`}
        description="Deletion is blocked if any Inbound Route, IVR, Schedule, or Queue still references this ring group."
        confirmLabel="Delete Ring Group"
        destructive
        loading={deleting}
      />
    </div>
  );
}
