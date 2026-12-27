"use client";

import type { RouteDestinationKind } from "@/lib/routing-engine";
import { Label, Select } from "@/components/ui/primitives";

export interface DestinationCatalog {
  extensions: Array<{ number: string; displayName: string }>;
  ivrs: Array<{ slug: string; name: string }>;
  ringGroups: Array<{ slug: string; name: string }>;
  queues: Array<{ slug: string; name: string }>;
  schedules: Array<{ slug: string; name: string }>;
}

const DEST_TYPE_LABELS: Record<RouteDestinationKind, string> = {
  EXTENSION: "Extension",
  VOICEMAIL: "Voicemail Box",
  IVR: "IVR Menu",
  RING_GROUP: "Ring Group",
  QUEUE: "Call Queue",
  SCHEDULE: "Business Schedule",
  HANGUP: "Hang Up",
};

export function formatDestinationLabel(
  type: RouteDestinationKind,
  value: string | null,
  catalog?: DestinationCatalog,
): string {
  if (type === "HANGUP") return "Hang Up";
  if (!value) return DEST_TYPE_LABELS[type];
  if (type === "EXTENSION") {
    const found = catalog?.extensions.find((e) => e.number === value);
    return found ? `Ext ${found.number} (${found.displayName})` : `Ext ${value}`;
  }
  if (type === "VOICEMAIL") {
    return `VM ${value}`;
  }
  if (type === "IVR") {
    const found = catalog?.ivrs.find((i) => i.slug === value);
    return found ? `IVR: ${found.name}` : `IVR: ${value}`;
  }
  if (type === "RING_GROUP") {
    const found = catalog?.ringGroups.find((r) => r.slug === value);
    return found ? `RG: ${found.name}` : `RG: ${value}`;
  }
  if (type === "QUEUE") {
    const found = catalog?.queues.find((q) => q.slug === value);
    return found ? `Queue: ${found.name}` : `Queue: ${value}`;
  }
  if (type === "SCHEDULE") {
    const found = catalog?.schedules.find((s) => s.slug === value);
    return found ? `Sched: ${found.name}` : `Sched: ${value}`;
  }
  return `${type}: ${value}`;
}

export function defaultValueForType(
  type: RouteDestinationKind,
  catalog: DestinationCatalog,
): string {
  if (type === "HANGUP") return "hangup";
  if (type === "EXTENSION" || type === "VOICEMAIL") {
    return catalog.extensions[0]?.number ?? "101";
  }
  if (type === "IVR") return catalog.ivrs[0]?.slug ?? "";
  if (type === "RING_GROUP") return catalog.ringGroups[0]?.slug ?? "";
  if (type === "QUEUE") return catalog.queues[0]?.slug ?? "";
  if (type === "SCHEDULE") return catalog.schedules[0]?.slug ?? "";
  return "";
}

export function DestinationPicker({
  label,
  type,
  value,
  catalog,
  excludeNode,
  onChange,
  compact = false,
}: {
  label?: string;
  type: RouteDestinationKind;
  value: string;
  catalog: DestinationCatalog;
  excludeNode?: { type: RouteDestinationKind; slug: string };
  onChange: (nextType: RouteDestinationKind, nextValue: string) => void;
  compact?: boolean;
}) {
  const optionsForType = (t: RouteDestinationKind): Array<{ value: string; label: string }> => {
    if (t === "EXTENSION" || t === "VOICEMAIL") {
      return catalog.extensions.map((e) => ({
        value: e.number,
        label: `${e.number} — ${e.displayName}`,
      }));
    }
    if (t === "IVR") {
      return catalog.ivrs
        .filter((i) => !(excludeNode?.type === "IVR" && excludeNode.slug === i.slug))
        .map((i) => ({ value: i.slug, label: `${i.name} (${i.slug})` }));
    }
    if (t === "RING_GROUP") {
      return catalog.ringGroups
        .filter((r) => !(excludeNode?.type === "RING_GROUP" && excludeNode.slug === r.slug))
        .map((r) => ({ value: r.slug, label: `${r.name} (${r.slug})` }));
    }
    if (t === "QUEUE") {
      return catalog.queues
        .filter((q) => !(excludeNode?.type === "QUEUE" && excludeNode.slug === q.slug))
        .map((q) => ({ value: q.slug, label: `${q.name} (${q.slug})` }));
    }
    if (t === "SCHEDULE") {
      return catalog.schedules
        .filter((s) => !(excludeNode?.type === "SCHEDULE" && excludeNode.slug === s.slug))
        .map((s) => ({ value: s.slug, label: `${s.name} (${s.slug})` }));
    }
    return [];
  };

  const choices = optionsForType(type);

  return (
    <div className={compact ? "grid grid-cols-1 gap-2 sm:grid-cols-2" : "space-y-1.5"}>
      {label ? <Label>{label}</Label> : null}
      <div className={compact ? "contents" : "grid grid-cols-1 gap-2 sm:grid-cols-2"}>
        <Select
          aria-label={label ? `${label} type` : "Destination type"}
          value={type}
          onChange={(e) => {
            const nextT = e.target.value as RouteDestinationKind;
            const nextOpts = optionsForType(nextT);
            onChange(nextT, nextT === "HANGUP" ? "hangup" : nextOpts[0]?.value ?? "");
          }}
        >
          {(Object.keys(DEST_TYPE_LABELS) as RouteDestinationKind[]).map((k) => (
            <option key={k} value={k}>
              {DEST_TYPE_LABELS[k]}
            </option>
          ))}
        </Select>
        {type !== "HANGUP" ? (
          <Select
            aria-label={label ? `${label} target` : "Destination target"}
            value={value}
            onChange={(e) => onChange(type, e.target.value)}
            disabled={choices.length === 0}
          >
            {choices.length === 0 ? (
              <option value="">No targets configured yet</option>
            ) : (
              choices.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))
            )}
          </Select>
        ) : (
          <div className="flex h-9 items-center rounded-md border border-border bg-subtle px-3 text-xs text-ink-muted">
            Disconnect call cleanly
          </div>
        )}
      </div>
    </div>
  );
}
