"use client";

import { useState, type FormEvent } from "react";
import {
  CalendarClock,
  CalendarOff,
  Clock,
  Edit3,
  Play,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import type { AgentConfigValidationDto } from "@/server/pbx-client";
import type { RouteDestinationKind } from "@/lib/routing-engine";
import { DAY_LABELS, type ScheduleEvaluationResult } from "@/lib/schedule-engine";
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
  TableContainer,
} from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";
import { ConfigSyncBar } from "./config-sync-bar";
import {
  DestinationPicker,
  formatDestinationLabel,
  type DestinationCatalog,
} from "./destination-picker";

export interface ScheduleWindowDto {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
}

export interface ScheduleHolidayDto {
  name: string;
  date: string;
  allDay: boolean;
  startTime: string | null;
  endTime: string | null;
}

export interface ScheduleDto {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  openDestType: RouteDestinationKind;
  openDestValue: string;
  closedDestType: RouteDestinationKind;
  closedDestValue: string;
  enabled: boolean;
  version: number;
  windows: ScheduleWindowDto[];
  holidays: ScheduleHolidayDto[];
  currentStatus: ScheduleEvaluationResult;
}

const DEFAULT_WINDOWS: ScheduleWindowDto[] = [1, 2, 3, 4, 5].map((d) => ({
  dayOfWeek: d,
  startTime: "09:00",
  endTime: "17:00",
}));

export function SchedulesView({
  initialSchedules,
  defaultTimezone,
  catalog,
  initialValidation,
  initialAgentReachable,
  canWrite,
}: {
  initialSchedules: ScheduleDto[];
  defaultTimezone: string;
  catalog: DestinationCatalog;
  initialValidation: AgentConfigValidationDto | null;
  initialAgentReachable: boolean;
  canWrite: boolean;
}) {
  const { pushToast } = useToast();
  const [schedules, setSchedules] = useState<ScheduleDto[]>(initialSchedules);
  const [validation, setValidation] = useState<AgentConfigValidationDto | null>(initialValidation);
  const [agentReachable, setAgentReachable] = useState(initialAgentReachable);
  const [refreshing, setRefreshing] = useState(false);

  // Simulator state
  const [simScheduleId, setSimScheduleId] = useState(initialSchedules[0]?.id ?? "");
  const [simTimestamp, setSimTimestamp] = useState("2026-03-08T13:30:00Z");
  const [simResult, setSimResult] = useState<ScheduleEvaluationResult | null>(null);
  const [simulating, setSimulating] = useState(false);

  // Create/Edit Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ScheduleDto | null>(null);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [timezone, setTimezone] = useState(defaultTimezone);
  const [openDestType, setOpenDestType] = useState<RouteDestinationKind>("EXTENSION");
  const [openDestValue, setOpenDestValue] = useState(catalog.extensions[0]?.number ?? "101");
  const [closedDestType, setClosedDestType] = useState<RouteDestinationKind>("VOICEMAIL");
  const [closedDestValue, setClosedDestValue] = useState(catalog.extensions[0]?.number ?? "101");
  const [windows, setWindows] = useState<ScheduleWindowDto[]>(DEFAULT_WINDOWS);
  const [holidays, setHolidays] = useState<ScheduleHolidayDto[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<ScheduleDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  const reloadAll = async () => {
    setRefreshing(true);
    try {
      const [sRes, vRes] = await Promise.all([
        fetch("/api/v1/schedules", { cache: "no-store" }),
        fetch("/api/v1/config/revisions", { cache: "no-store" }),
      ]);
      const sBody = (await sRes.json()) as { ok?: boolean; data?: { schedules: ScheduleDto[] } };
      const vBody = (await vRes.json()) as {
        ok?: boolean;
        data?: { agentReachable: boolean; validation: AgentConfigValidationDto | null };
      };
      if (sBody.ok && sBody.data) {
        setSchedules(sBody.data.schedules);
        if (!simScheduleId && sBody.data.schedules[0]) setSimScheduleId(sBody.data.schedules[0].id);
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
    setTimezone(defaultTimezone);
    setOpenDestType("EXTENSION");
    setOpenDestValue(catalog.extensions[0]?.number ?? "101");
    setClosedDestType("VOICEMAIL");
    setClosedDestValue(catalog.extensions[0]?.number ?? "101");
    setWindows(DEFAULT_WINDOWS.map((w) => ({ ...w })));
    setHolidays([]);
    setFormError(null);
    setModalOpen(true);
  };

  const openEdit = (s: ScheduleDto) => {
    setEditing(s);
    setName(s.name);
    setSlug(s.slug);
    setTimezone(s.timezone);
    setOpenDestType(s.openDestType);
    setOpenDestValue(s.openDestValue);
    setClosedDestType(s.closedDestType);
    setClosedDestValue(s.closedDestValue);
    setWindows(s.windows.map((w) => ({ ...w })));
    setHolidays(s.holidays.map((h) => ({ ...h })));
    setFormError(null);
    setModalOpen(true);
  };

  const handleSimulate = async (overrideIso?: string) => {
    const targetId = simScheduleId || schedules[0]?.id;
    const ts = overrideIso ?? simTimestamp;
    if (overrideIso) setSimTimestamp(overrideIso);
    if (!targetId) return;

    setSimulating(true);
    try {
      const res = await fetch("/api/v1/schedules/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scheduleId: targetId, timestampIso: ts }),
      });
      const body = (await res.json()) as {
        ok?: boolean;
        data?: ScheduleEvaluationResult;
        error?: { message?: string };
      };
      if (!res.ok || !body.ok || !body.data) {
        throw new Error(body.error?.message ?? "Simulation failed.");
      }
      setSimResult(body.data);
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Simulation error",
        description: err instanceof Error ? err.message : "Enter a valid ISO-8601 timestamp with Z or offset",
      });
    } finally {
      setSimulating(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      const payload = {
        name: name.trim(),
        ...(editing ? { version: editing.version } : { slug: slug.trim().toLowerCase() }),
        timezone: timezone.trim(),
        openDestType,
        openDestValue: openDestType === "HANGUP" ? "hangup" : openDestValue,
        closedDestType,
        closedDestValue: closedDestType === "HANGUP" ? "hangup" : closedDestValue,
        windows,
        holidays: holidays.map((h) => ({
          name: h.name.trim(),
          date: h.date.trim(),
          allDay: h.allDay,
          startTime: h.allDay ? null : h.startTime,
          endTime: h.allDay ? null : h.endTime,
        })),
        enabled: true,
      };
      const url = editing ? `/api/v1/schedules/${editing.id}` : "/api/v1/schedules";
      const res = await fetch(url, {
        method: editing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !body.ok) {
        throw new Error(body.error?.message ?? "Failed to save schedule.");
      }
      setModalOpen(false);
      pushToast({
        variant: "success",
        title: editing ? `Updated Schedule "${name}"` : `Created Schedule "${name}"`,
        description: "Click Apply to Asterisk to publish timezone-aware GotoIfTime rules.",
      });
      await reloadAll();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not save schedule.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/v1/schedules/${deleteTarget.id}`, { method: "DELETE" });
      const body = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !body.ok) {
        throw new Error(body.error?.message ?? "Delete blocked.");
      }
      pushToast({ variant: "success", title: `Deleted Schedule "${deleteTarget.name}"` });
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
          <h1 className="text-xl font-semibold tracking-tight text-ink">Schedules & Holidays</h1>
          <p className="mt-0.5 text-sm text-ink-secondary">
            Timezone-aware business hours and holiday overrides with automatic Daylight Saving Time (DST) handling.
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
              New Schedule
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

      {schedules.length > 0 ? (
        <Card>
          <CardHeader className="py-3">
            <CardTitle className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-ink-muted">
              <Clock className="h-4 w-4" />
              Schedule & DST Edge-Case Simulator
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 pt-0">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
              <div className="sm:col-span-4">
                <Select
                  aria-label="Schedule to simulate"
                  value={simScheduleId || schedules[0]?.id || ""}
                  onChange={(e) => setSimScheduleId(e.target.value)}
                >
                  {schedules.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.timezone})
                    </option>
                  ))}
                </Select>
              </div>
              <div className="sm:col-span-5">
                <Input
                  aria-label="UTC ISO-8601 timestamp"
                  value={simTimestamp}
                  onChange={(e) => setSimTimestamp(e.target.value)}
                  placeholder="2026-03-08T13:30:00Z"
                />
              </div>
              <div className="sm:col-span-3">
                <Button
                  size="sm"
                  className="h-9 w-full"
                  onClick={() => handleSimulate()}
                  disabled={simulating}
                >
                  <Play className="h-3.5 w-3.5" />
                  {simulating ? "Evaluating…" : "Evaluate"}
                </Button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-ink-muted">DST presets:</span>
              <button
                type="button"
                onClick={() => handleSimulate("2026-03-08T13:30:00Z")}
                className="rounded border border-border bg-subtle px-2 py-0.5 text-ink-secondary hover:bg-hover"
              >
                Spring Forward (Mar 8 13:30Z)
              </button>
              <button
                type="button"
                onClick={() => handleSimulate("2026-11-01T13:30:00Z")}
                className="rounded border border-border bg-subtle px-2 py-0.5 text-ink-secondary hover:bg-hover"
              >
                Fall Back (Nov 1 13:30Z)
              </button>
              <button
                type="button"
                onClick={() => handleSimulate(new Date().toISOString())}
                className="rounded border border-border bg-subtle px-2 py-0.5 text-ink-secondary hover:bg-hover"
              >
                Now (UTC)
              </button>
            </div>
            {simResult ? (
              <div className="rounded-md border border-border bg-subtle/60 p-3 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={simResult.isOpen ? "ok" : "warn"}>{simResult.state}</Badge>
                  <span className="font-mono text-ink">
                    {simResult.localDayLabel} {simResult.localDate} {simResult.localTime}{" "}
                    ({simResult.timezone})
                  </span>
                  <span className="text-ink-secondary">
                    → {formatDestinationLabel(simResult.destinationType, simResult.destinationValue, catalog)}
                  </span>
                </div>
                <p className="mt-1 text-ink-secondary">{simResult.reason}</p>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {schedules.length === 0 ? (
        <EmptyState
          icon={<CalendarClock className="h-5 w-5" />}
          title="No business schedules configured"
          description="Create a timezone-aware schedule with business hours and holiday overrides to control open vs. after-hours call routing."
          action={
            canWrite ? (
              <Button size="sm" onClick={openCreate}>
                <Plus className="h-4 w-4" />
                Create Schedule
              </Button>
            ) : undefined
          }
        />
      ) : (
        <TableContainer>
          <table className="w-full min-w-[760px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border bg-subtle/60 text-xs uppercase tracking-wider text-ink-muted">
                <th className="px-4 py-2.5 font-medium">Schedule</th>
                <th className="px-4 py-2.5 font-medium">Current State</th>
                <th className="px-4 py-2.5 font-medium">Open Target</th>
                <th className="px-4 py-2.5 font-medium">Closed / Holiday Target</th>
                {canWrite ? <th className="px-4 py-2.5 text-right font-medium">Actions</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {schedules.map((s) => (
                <tr key={s.id} className="hover:bg-hover/60">
                  <td className="px-4 py-3">
                    <div className="font-medium text-ink">{s.name}</div>
                    <div className="font-mono text-xs text-ink-muted">
                      schedule-{s.slug} · {s.timezone} · {s.windows.length} window(s), {s.holidays.length} holiday(s)
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <Badge tone={s.currentStatus.isOpen ? "ok" : "warn"} dot>
                      {s.currentStatus.state}
                    </Badge>
                    <div className="mt-0.5 font-mono text-[11px] text-ink-muted">
                      {s.currentStatus.localDayLabel} {s.currentStatus.localTime}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs text-ink-secondary">
                    {formatDestinationLabel(s.openDestType, s.openDestValue, catalog)}
                  </td>
                  <td className="px-4 py-3 text-xs text-ink-secondary">
                    {formatDestinationLabel(s.closedDestType, s.closedDestValue, catalog)}
                  </td>
                  {canWrite ? (
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => openEdit(s)}
                          aria-label={`Edit ${s.name}`}
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setDeleteTarget(s)}
                          aria-label={`Delete ${s.name}`}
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
        title={editing ? `Edit Schedule — ${editing.name}` : "Create Business Schedule"}
        description="Define IANA timezone, weekly open hours, holiday overrides, and open/closed routing destinations."
        size="lg"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          {formError ? <ErrorState title="Validation error" description={formError} /> : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="sch-name">Schedule Name</Label>
              <Input
                id="sch-name"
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
                placeholder="Main Office Hours"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sch-slug">Slug Identifier</Label>
              <Input
                id="sch-slug"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                disabled={Boolean(editing)}
                placeholder="office-hours"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sch-tz">IANA Timezone</Label>
              <Input
                id="sch-tz"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                placeholder="America/Toronto"
                required
              />
            </div>
          </div>

          <DestinationPicker
            label="When OPEN Route To"
            type={openDestType}
            value={openDestValue}
            catalog={catalog}
            excludeNode={editing ? { type: "SCHEDULE", slug: editing.slug } : undefined}
            onChange={(t, v) => {
              setOpenDestType(t);
              setOpenDestValue(v);
            }}
          />

          <DestinationPicker
            label="When CLOSED or HOLIDAY Route To"
            type={closedDestType}
            value={closedDestValue}
            catalog={catalog}
            excludeNode={editing ? { type: "SCHEDULE", slug: editing.slug } : undefined}
            onChange={(t, v) => {
              setClosedDestType(t);
              setClosedDestValue(v);
            }}
          />

          {/* Weekly Business Windows */}
          <div className="space-y-2 rounded-lg border border-border bg-subtle/40 p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-ink">Weekly Open Windows</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  setWindows([...windows, { dayOfWeek: 1, startTime: "09:00", endTime: "17:00" }])
                }
              >
                <Plus className="h-3.5 w-3.5" />
                Add Window
              </Button>
            </div>
            {windows.length === 0 ? (
              <p className="text-xs text-ink-muted">No open windows (schedule always routes to Closed).</p>
            ) : (
              windows.map((w, idx) => (
                <div key={idx} className="grid grid-cols-12 items-center gap-2">
                  <div className="col-span-4">
                    <Select
                      aria-label="Day of week"
                      value={String(w.dayOfWeek)}
                      onChange={(e) => {
                        const next = [...windows];
                        next[idx] = { ...w, dayOfWeek: Number(e.target.value) };
                        setWindows(next);
                      }}
                    >
                      {DAY_LABELS.map((lbl, dIdx) => (
                        <option key={lbl} value={dIdx}>
                          {lbl}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div className="col-span-3">
                    <Input
                      aria-label="Start time"
                      value={w.startTime}
                      onChange={(e) => {
                        const next = [...windows];
                        next[idx] = { ...w, startTime: e.target.value };
                        setWindows(next);
                      }}
                      placeholder="09:00"
                    />
                  </div>
                  <div className="col-span-3">
                    <Input
                      aria-label="End time"
                      value={w.endTime}
                      onChange={(e) => {
                        const next = [...windows];
                        next[idx] = { ...w, endTime: e.target.value };
                        setWindows(next);
                      }}
                      placeholder="17:00"
                    />
                  </div>
                  <div className="col-span-2 text-right">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Remove window"
                      onClick={() => setWindows(windows.filter((_, i) => i !== idx))}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-red-600 dark:text-red-400" />
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Holiday Overrides */}
          <div className="space-y-2 rounded-lg border border-border bg-subtle/40 p-3">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                <CalendarOff className="h-3.5 w-3.5" />
                Holiday Overrides (Always Closed)
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  setHolidays([
                    ...holidays,
                    {
                      name: "Public Holiday",
                      date: "2026-07-01",
                      allDay: true,
                      startTime: null,
                      endTime: null,
                    },
                  ])
                }
              >
                <Plus className="h-3.5 w-3.5" />
                Add Holiday
              </Button>
            </div>
            {holidays.map((h, idx) => (
              <div key={idx} className="grid grid-cols-12 items-center gap-2">
                <div className="col-span-5">
                  <Input
                    aria-label="Holiday name"
                    value={h.name}
                    onChange={(e) => {
                      const next = [...holidays];
                      next[idx] = { ...h, name: e.target.value };
                      setHolidays(next);
                    }}
                    placeholder="Canada Day"
                  />
                </div>
                <div className="col-span-5">
                  <Input
                    aria-label="Holiday date"
                    value={h.date}
                    onChange={(e) => {
                      const next = [...holidays];
                      next[idx] = { ...h, date: e.target.value };
                      setHolidays(next);
                    }}
                    placeholder="2026-07-01"
                  />
                </div>
                <div className="col-span-2 text-right">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Remove holiday"
                    onClick={() => setHolidays(holidays.filter((_, i) => i !== idx))}
                  >
                    <Trash2 className="h-3.5 w-3.5 text-red-600 dark:text-red-400" />
                  </Button>
                </div>
              </div>
            ))}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? "Saving…" : editing ? "Save Schedule" : "Create Schedule"}
            </Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title={`Delete schedule "${deleteTarget?.name ?? ""}"?`}
        description="Deletion is blocked if any Inbound Route, IVR, Ring Group, or Queue still points to this schedule."
        confirmLabel="Delete Schedule"
        destructive
        loading={deleting}
      />
    </div>
  );
}
