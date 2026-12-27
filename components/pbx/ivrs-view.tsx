"use client";

import { useState, type FormEvent } from "react";
import {
  AlertCircle,
  ArrowDown,
  Clock,
  Edit3,
  GitFork,
  Hash,
  Plus,
  RefreshCw,
  Trash2,
  Volume2,
} from "lucide-react";
import type { AgentConfigValidationDto } from "@/server/pbx-client";
import type { RouteDestinationKind } from "@/lib/routing-engine";
import { BUILT_IN_PROMPTS } from "@/lib/validation";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Input,
  Label,
  Modal,
  Select,
} from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";
import { ConfigSyncBar } from "./config-sync-bar";
import {
  DestinationPicker,
  formatDestinationLabel,
  type DestinationCatalog,
} from "./destination-picker";

export interface IvrOptionDto {
  id?: string;
  digit: string;
  label: string;
  destinationType: RouteDestinationKind;
  destinationValue: string;
}

export interface IvrMenuDto {
  id: string;
  name: string;
  slug: string;
  greetingAssetId: string | null;
  greetingAssetName: string | null;
  builtInPrompt: string | null;
  timeoutSeconds: number;
  maxRetries: number;
  invalidDestType: RouteDestinationKind;
  invalidDestValue: string;
  timeoutDestType: RouteDestinationKind;
  timeoutDestValue: string;
  enabled: boolean;
  version: number;
  options: IvrOptionDto[];
}

export function IvrsView({
  initialIvrs,
  audioAssets,
  catalog,
  initialValidation,
  initialAgentReachable,
  canWrite,
}: {
  initialIvrs: IvrMenuDto[];
  audioAssets: Array<{ id: string; name: string; durationMs: number }>;
  catalog: DestinationCatalog;
  initialValidation: AgentConfigValidationDto | null;
  initialAgentReachable: boolean;
  canWrite: boolean;
}) {
  const { pushToast } = useToast();
  const [ivrs, setIvrs] = useState<IvrMenuDto[]>(initialIvrs);
  const [selectedId, setSelectedId] = useState<string | null>(initialIvrs[0]?.id ?? null);
  const [validation, setValidation] = useState<AgentConfigValidationDto | null>(initialValidation);
  const [agentReachable, setAgentReachable] = useState(initialAgentReachable);
  const [refreshing, setRefreshing] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<IvrMenuDto | null>(null);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [greetingAssetId, setGreetingAssetId] = useState<string>("");
  const [builtInPrompt, setBuiltInPrompt] = useState<string>("beep");
  const [timeoutSeconds, setTimeoutSeconds] = useState("5");
  const [maxRetries, setMaxRetries] = useState("1");
  const [invalidDestType, setInvalidDestType] = useState<RouteDestinationKind>("VOICEMAIL");
  const [invalidDestValue, setInvalidDestValue] = useState(catalog.extensions[0]?.number ?? "101");
  const [timeoutDestType, setTimeoutDestType] = useState<RouteDestinationKind>("VOICEMAIL");
  const [timeoutDestValue, setTimeoutDestValue] = useState(catalog.extensions[0]?.number ?? "101");
  const [options, setOptions] = useState<IvrOptionDto[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<IvrMenuDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  const selected = ivrs.find((m) => m.id === selectedId) ?? ivrs[0] ?? null;

  const reloadAll = async () => {
    setRefreshing(true);
    try {
      const [iRes, vRes] = await Promise.all([
        fetch("/api/v1/ivrs", { cache: "no-store" }),
        fetch("/api/v1/config/revisions", { cache: "no-store" }),
      ]);
      const iBody = (await iRes.json()) as { ok?: boolean; data?: { ivrs: IvrMenuDto[] } };
      const vBody = (await vRes.json()) as {
        ok?: boolean;
        data?: { agentReachable: boolean; validation: AgentConfigValidationDto | null };
      };
      if (iBody.ok && iBody.data) {
        setIvrs(iBody.data.ivrs);
        if (!selectedId && iBody.data.ivrs[0]) setSelectedId(iBody.data.ivrs[0].id);
      }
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
    setGreetingAssetId(audioAssets[0]?.id ?? "");
    setBuiltInPrompt("beep");
    setTimeoutSeconds("5");
    setMaxRetries("1");
    setInvalidDestType("VOICEMAIL");
    setInvalidDestValue(catalog.extensions[0]?.number ?? "101");
    setTimeoutDestType("VOICEMAIL");
    setTimeoutDestValue(catalog.extensions[0]?.number ?? "101");
    setOptions([
      {
        digit: "1",
        label: "Sales",
        destinationType: "EXTENSION",
        destinationValue: catalog.extensions[0]?.number ?? "101",
      },
    ]);
    setFormError(null);
    setModalOpen(true);
  };

  const openEdit = (ivr: IvrMenuDto) => {
    setEditing(ivr);
    setName(ivr.name);
    setSlug(ivr.slug);
    setGreetingAssetId(ivr.greetingAssetId ?? "");
    setBuiltInPrompt(ivr.builtInPrompt ?? "beep");
    setTimeoutSeconds(String(ivr.timeoutSeconds));
    setMaxRetries(String(ivr.maxRetries));
    setInvalidDestType(ivr.invalidDestType);
    setInvalidDestValue(ivr.invalidDestValue);
    setTimeoutDestType(ivr.timeoutDestType);
    setTimeoutDestValue(ivr.timeoutDestValue);
    setOptions(ivr.options.map((o) => ({ ...o })));
    setFormError(null);
    setModalOpen(true);
  };

  const addOptionRow = () => {
    const used = new Set(options.map((o) => o.digit));
    const candidates = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "*", "#"];
    const nextDigit = candidates.find((d) => !used.has(d));
    if (!nextDigit) return;
    setOptions([
      ...options,
      {
        digit: nextDigit,
        label: `Option ${nextDigit}`,
        destinationType: "EXTENSION",
        destinationValue: catalog.extensions[0]?.number ?? "101",
      },
    ]);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      const payload = {
        name: name.trim(),
        ...(editing ? { version: editing.version } : { slug: slug.trim().toLowerCase() }),
        greetingAssetId: greetingAssetId || null,
        builtInPrompt: greetingAssetId ? null : builtInPrompt,
        timeoutSeconds: Number(timeoutSeconds),
        maxRetries: Number(maxRetries),
        invalidDestType,
        invalidDestValue: invalidDestType === "HANGUP" ? "hangup" : invalidDestValue,
        timeoutDestType,
        timeoutDestValue: timeoutDestType === "HANGUP" ? "hangup" : timeoutDestValue,
        options: options.map((o) => ({
          digit: o.digit,
          label: o.label.trim() || `Option ${o.digit}`,
          destinationType: o.destinationType,
          destinationValue: o.destinationType === "HANGUP" ? "hangup" : o.destinationValue,
        })),
        enabled: true,
      };

      const url = editing ? `/api/v1/ivrs/${editing.id}` : "/api/v1/ivrs";
      const res = await fetch(url, {
        method: editing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json()) as {
        ok?: boolean;
        data?: { id: string };
        error?: { message?: string };
      };
      if (!res.ok || !body.ok) {
        throw new Error(body.error?.message ?? "Failed to save IVR menu.");
      }

      setModalOpen(false);
      if (body.data?.id) setSelectedId(body.data.id);
      pushToast({
        variant: "success",
        title: editing ? `Updated IVR "${name}"` : `Created IVR "${name}"`,
        description: "Click Apply to Asterisk to publish dialplan changes.",
      });
      await reloadAll();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not save IVR menu.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/v1/ivrs/${deleteTarget.id}`, { method: "DELETE" });
      const body = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !body.ok) {
        throw new Error(body.error?.message ?? "Delete failed.");
      }
      pushToast({ variant: "success", title: `Deleted IVR "${deleteTarget.name}"` });
      if (selectedId === deleteTarget.id) setSelectedId(null);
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
          <h1 className="text-xl font-semibold tracking-tight text-ink">IVR Flow Builder</h1>
          <p className="mt-0.5 text-sm text-ink-secondary">
            Build interactive voice menus with DTMF branches, greeting prompts, retry limits, and loop-checked destinations.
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
              New IVR Menu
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

      {ivrs.length === 0 ? (
        <EmptyState
          icon={<GitFork className="h-5 w-5" />}
          title="No IVR menus configured"
          description="Create an interactive auto-attendant menu and connect it to an Inbound Route or Business Schedule."
          action={
            canWrite ? (
              <Button size="sm" onClick={openCreate}>
                <Plus className="h-4 w-4" />
                Create First IVR Menu
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left Menu Selector */}
          <div className="space-y-2 lg:col-span-4">
            <p className="text-xs font-medium uppercase tracking-wider text-ink-muted">
              IVR Menus ({ivrs.length})
            </p>
            {ivrs.map((m) => {
              const active = selected?.id === m.id;
              return (
                <div
                  key={m.id}
                  onClick={() => setSelectedId(m.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") setSelectedId(m.id);
                  }}
                  className={`cursor-pointer rounded-lg border p-3.5 transition-colors ${
                    active
                      ? "border-ink bg-subtle/80"
                      : "border-border bg-card hover:bg-hover/60"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-ink">{m.name}</p>
                      <p className="font-mono text-xs text-ink-muted">ivr-{m.slug}</p>
                    </div>
                    <Badge tone={m.enabled ? "ok" : "neutral"}>
                      {m.options.length} key{m.options.length === 1 ? "" : "s"}
                    </Badge>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-secondary">
                    <span className="inline-flex items-center gap-1">
                      <Volume2 className="h-3 w-3 text-ink-muted" />
                      {m.greetingAssetName ?? `Built-in: ${m.builtInPrompt ?? "beep"}`}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Right Visual IVR Flow Canvas */}
          {selected ? (
            <div className="lg:col-span-8">
              <Card>
                <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-base">
                      <GitFork className="h-4 w-4 text-ink-muted" />
                      {selected.name}
                    </CardTitle>
                    <p className="mt-0.5 font-mono text-xs text-ink-muted">
                      Context [ivr-{selected.slug}] · Timeout {selected.timeoutSeconds}s · Max Retries {selected.maxRetries}
                    </p>
                  </div>
                  {canWrite ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button variant="outline" size="sm" onClick={() => openEdit(selected)}>
                        <Edit3 className="h-3.5 w-3.5" />
                        Edit Flow
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setDeleteTarget(selected)}
                        aria-label={`Delete ${selected.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-red-600 dark:text-red-400" />
                      </Button>
                    </div>
                  ) : null}
                </CardHeader>

                <CardContent className="space-y-4">
                  {/* Visual Entry Node */}
                  <div className="mx-auto max-w-xl rounded-lg border-2 border-border bg-subtle/50 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-ink-muted">
                        <Volume2 className="h-3.5 w-3.5" />
                        1. Entry & Greeting Prompt
                      </span>
                      <Badge tone="accent">DTMF Wait {selected.timeoutSeconds}s</Badge>
                    </div>
                    <p className="mt-1.5 text-sm font-medium text-ink">
                      {selected.greetingAssetName
                        ? `Custom Prompt: ${selected.greetingAssetName}`
                        : `Asterisk Built-in Prompt: ${selected.builtInPrompt ?? "beep"}`}
                    </p>
                    {selected.greetingAssetId ? (
                      <audio
                        controls
                        preload="none"
                        src={`/api/v1/audio/${selected.greetingAssetId}`}
                        className="mt-2.5 h-8 w-full max-w-xs"
                      />
                    ) : null}
                  </div>

                  <div className="flex justify-center">
                    <ArrowDown className="h-5 w-5 text-ink-muted" />
                  </div>

                  {/* Visual DTMF Branch Grid */}
                  <div>
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-muted">
                      2. DTMF Keypress Branches
                    </p>
                    {selected.options.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-ink-muted">
                        No keypress options configured — calls will follow Timeout or Invalid fallback.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {selected.options.map((opt) => (
                          <div
                            key={opt.digit}
                            className="flex items-start gap-3 rounded-lg border border-border bg-card p-3"
                          >
                            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-subtle font-mono text-base font-bold text-ink">
                              {opt.digit}
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-sm font-medium text-ink">{opt.label}</p>
                              <p className="mt-0.5 truncate text-xs text-ink-secondary">
                                → {formatDestinationLabel(opt.destinationType, opt.destinationValue, catalog)}
                              </p>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Visual Fallback Branches */}
                  <div className="grid grid-cols-1 gap-3 border-t border-border pt-4 sm:grid-cols-2">
                    <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 p-3">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-400">
                        <AlertCircle className="h-3.5 w-3.5" />
                        Invalid Key (after {selected.maxRetries} retr{selected.maxRetries === 1 ? "y" : "ies"})
                      </div>
                      <p className="mt-1 text-xs text-ink">
                        → {formatDestinationLabel(selected.invalidDestType, selected.invalidDestValue, catalog)}
                      </p>
                    </div>
                    <div className="rounded-lg border border-border bg-subtle/60 p-3">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-ink-secondary">
                        <Clock className="h-3.5 w-3.5" />
                        Input Timeout (after {selected.timeoutSeconds}s × {selected.maxRetries + 1})
                      </div>
                      <p className="mt-1 text-xs text-ink">
                        → {formatDestinationLabel(selected.timeoutDestType, selected.timeoutDestValue, catalog)}
                      </p>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </div>
          ) : null}
        </div>
      )}

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? `Edit IVR — ${editing.name}` : "Create IVR Menu"}
        description="Configure greeting prompt, DTMF keypress options, and fallback destinations. Routing cycles are blocked automatically."
        size="lg"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          {formError ? <ErrorState title="Validation error" description={formError} /> : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ivr-name">Menu Name</Label>
              <Input
                id="ivr-name"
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
                placeholder="Main Reception IVR"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ivr-slug">Slug Identifier</Label>
              <Input
                id="ivr-slug"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                disabled={Boolean(editing)}
                placeholder="main-ivr"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ivr-audio">Custom Uploaded Greeting</Label>
              <Select
                id="ivr-audio"
                value={greetingAssetId}
                onChange={(e) => setGreetingAssetId(e.target.value)}
              >
                <option value="">Use Asterisk Built-in Prompt</option>
                {audioAssets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({(a.durationMs / 1000).toFixed(1)}s)
                  </option>
                ))}
              </Select>
            </div>
            {!greetingAssetId ? (
              <div className="space-y-1.5">
                <Label htmlFor="ivr-builtin">Built-in Prompt</Label>
                <Select
                  id="ivr-builtin"
                  value={builtInPrompt}
                  onChange={(e) => setBuiltInPrompt(e.target.value)}
                >
                  {BUILT_IN_PROMPTS.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </Select>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1.5">
                  <Label htmlFor="ivr-timeout">Timeout (s)</Label>
                  <Input
                    id="ivr-timeout"
                    type="number"
                    min={2}
                    max={30}
                    value={timeoutSeconds}
                    onChange={(e) => setTimeoutSeconds(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ivr-retries">Max Retries</Label>
                  <Input
                    id="ivr-retries"
                    type="number"
                    min={0}
                    max={5}
                    value={maxRetries}
                    onChange={(e) => setMaxRetries(e.target.value)}
                  />
                </div>
              </div>
            )}
          </div>

          {!greetingAssetId ? (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="ivr-timeout-2">DTMF Timeout (seconds)</Label>
                <Input
                  id="ivr-timeout-2"
                  type="number"
                  min={2}
                  max={30}
                  value={timeoutSeconds}
                  onChange={(e) => setTimeoutSeconds(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ivr-retries-2">Max Retries</Label>
                <Input
                  id="ivr-retries-2"
                  type="number"
                  min={0}
                  max={5}
                  value={maxRetries}
                  onChange={(e) => setMaxRetries(e.target.value)}
                />
              </div>
            </div>
          ) : null}

          {/* DTMF Keypress Options Builder */}
          <div className="space-y-2 rounded-lg border border-border bg-subtle/40 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                <Hash className="h-3.5 w-3.5" />
                DTMF Keypress Options
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={addOptionRow}
                disabled={options.length >= 12}
              >
                <Plus className="h-3.5 w-3.5" />
                Add Key
              </Button>
            </div>
            {options.map((opt, idx) => (
              <div
                key={`${opt.digit}-${idx}`}
                className="grid grid-cols-1 gap-2 rounded-md border border-border bg-card p-2.5 sm:grid-cols-12"
              >
                <div className="sm:col-span-2">
                  <Select
                    aria-label="DTMF Digit"
                    value={opt.digit}
                    onChange={(e) => {
                      const next = [...options];
                      next[idx] = { ...opt, digit: e.target.value };
                      setOptions(next);
                    }}
                  >
                    {["1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "*", "#"].map((d) => (
                      <option key={d} value={d}>
                        Key {d}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="sm:col-span-3">
                  <Input
                    aria-label="Option label"
                    value={opt.label}
                    onChange={(e) => {
                      const next = [...options];
                      next[idx] = { ...opt, label: e.target.value };
                      setOptions(next);
                    }}
                    placeholder="Department"
                  />
                </div>
                <div className="sm:col-span-6">
                  <DestinationPicker
                    compact
                    type={opt.destinationType}
                    value={opt.destinationValue}
                    catalog={catalog}
                    excludeNode={editing ? { type: "IVR", slug: editing.slug } : undefined}
                    onChange={(t, v) => {
                      const next = [...options];
                      next[idx] = { ...opt, destinationType: t, destinationValue: v };
                      setOptions(next);
                    }}
                  />
                </div>
                <div className="flex items-center justify-end sm:col-span-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove key ${opt.digit}`}
                    onClick={() => setOptions(options.filter((_, i) => i !== idx))}
                  >
                    <Trash2 className="h-3.5 w-3.5 text-red-600 dark:text-red-400" />
                  </Button>
                </div>
              </div>
            ))}
          </div>

          <DestinationPicker
            label="Invalid Selection Destination"
            type={invalidDestType}
            value={invalidDestValue}
            catalog={catalog}
            excludeNode={editing ? { type: "IVR", slug: editing.slug } : undefined}
            onChange={(t, v) => {
              setInvalidDestType(t);
              setInvalidDestValue(v);
            }}
          />

          <DestinationPicker
            label="Timeout Destination"
            type={timeoutDestType}
            value={timeoutDestValue}
            catalog={catalog}
            excludeNode={editing ? { type: "IVR", slug: editing.slug } : undefined}
            onChange={(t, v) => {
              setTimeoutDestType(t);
              setTimeoutDestValue(v);
            }}
          />

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? "Saving…" : editing ? "Save Flow" : "Create IVR"}
            </Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title={`Delete IVR "${deleteTarget?.name ?? ""}"?`}
        description="Deletion is blocked if any Inbound Route, Schedule, Ring Group, Queue, or IVR still points here."
        confirmLabel="Delete IVR"
        destructive
        loading={deleting}
      />
    </div>
  );
}
