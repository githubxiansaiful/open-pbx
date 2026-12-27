import type { RouteDestinationKind } from "./routing-engine.ts";

export interface RouteGraphDestination {
  type: RouteDestinationKind;
  value: string | null;
}

export interface RouteGraphInput {
  extensionNumbers: readonly string[];
  audioAssetIds: readonly string[];
  inboundRoutes: ReadonlyArray<{
    id: string;
    name: string;
    destinationType: RouteDestinationKind;
    destinationValue: string;
    fallbackType: RouteDestinationKind;
    fallbackValue: string | null;
    enabled: boolean;
  }>;
  ivrMenus: ReadonlyArray<{
    id: string;
    name: string;
    slug: string;
    greetingAssetId: string | null;
    invalidDestType: RouteDestinationKind;
    invalidDestValue: string;
    timeoutDestType: RouteDestinationKind;
    timeoutDestValue: string;
    options: ReadonlyArray<{
      digit: string;
      destinationType: RouteDestinationKind;
      destinationValue: string;
    }>;
    enabled: boolean;
  }>;
  ringGroups: ReadonlyArray<{
    id: string;
    name: string;
    slug: string;
    members: readonly string[];
    fallbackType: RouteDestinationKind;
    fallbackValue: string | null;
    enabled: boolean;
  }>;
  queues: ReadonlyArray<{
    id: string;
    name: string;
    slug: string;
    members: readonly string[];
    overflowType: RouteDestinationKind;
    overflowValue: string | null;
    enabled: boolean;
  }>;
  schedules: ReadonlyArray<{
    id: string;
    name: string;
    slug: string;
    openDestType: RouteDestinationKind;
    openDestValue: string;
    closedDestType: RouteDestinationKind;
    closedDestValue: string;
    enabled: boolean;
  }>;
}

export interface RouteGraphValidationResult {
  valid: boolean;
  errors: string[];
  cycles: string[][];
}

function destNodeKey(dest: RouteGraphDestination): string | null {
  if (!dest.value) return null;
  if (dest.type === "IVR") return `ivr:${dest.value}`;
  if (dest.type === "RING_GROUP") return `ringgroup:${dest.value}`;
  if (dest.type === "QUEUE") return `queue:${dest.value}`;
  if (dest.type === "SCHEDULE") return `schedule:${dest.value}`;
  return null;
}

/**
 * Validates the complete PBX call-routing graph:
 * 1. Ensures every referenced destination (extension, voicemail, IVR, ring group, queue, schedule) exists.
 * 2. Ensures ring group/queue members and IVR audio assets exist.
 * 3. Detects directed routing cycles across IVRs, Ring Groups, Queues, and Schedules via 3-color DFS.
 */
export function validateRouteGraph(input: RouteGraphInput): RouteGraphValidationResult {
  const errors: string[] = [];

  const extSet = new Set(input.extensionNumbers);
  const audioSet = new Set(input.audioAssetIds);
  const ivrSet = new Set(input.ivrMenus.map((i) => i.slug));
  const rgSet = new Set(input.ringGroups.map((r) => r.slug));
  const queueSet = new Set(input.queues.map((q) => q.slug));
  const schedSet = new Set(input.schedules.map((s) => s.slug));

  const validateDest = (sourceLabel: string, dest: RouteGraphDestination) => {
    if (dest.type === "HANGUP") return;
    if (!dest.value) {
      errors.push(`${sourceLabel}: destination target is required for ${dest.type}.`);
      return;
    }
    if (dest.type === "EXTENSION" || dest.type === "VOICEMAIL") {
      if (!extSet.has(dest.value)) {
        errors.push(`${sourceLabel}: extension '${dest.value}' does not exist.`);
      }
    } else if (dest.type === "IVR") {
      if (!ivrSet.has(dest.value)) {
        errors.push(`${sourceLabel}: IVR menu '${dest.value}' does not exist.`);
      }
    } else if (dest.type === "RING_GROUP") {
      if (!rgSet.has(dest.value)) {
        errors.push(`${sourceLabel}: ring group '${dest.value}' does not exist.`);
      }
    } else if (dest.type === "QUEUE") {
      if (!queueSet.has(dest.value)) {
        errors.push(`${sourceLabel}: queue '${dest.value}' does not exist.`);
      }
    } else if (dest.type === "SCHEDULE") {
      if (!schedSet.has(dest.value)) {
        errors.push(`${sourceLabel}: schedule '${dest.value}' does not exist.`);
      }
    }
  };

  // Directed adjacency map between call-flow nodes (ivr:slug, ringgroup:slug, queue:slug, schedule:slug)
  const edges = new Map<string, string[]>();
  const addEdge = (from: string, dest: RouteGraphDestination) => {
    const to = destNodeKey(dest);
    if (!to) return;
    const list = edges.get(from) ?? [];
    list.push(to);
    edges.set(from, list);
  };

  for (const r of input.inboundRoutes) {
    validateDest(`Inbound route '${r.name}' primary`, {
      type: r.destinationType,
      value: r.destinationValue,
    });
    if (r.destinationType === "EXTENSION") {
      validateDest(`Inbound route '${r.name}' fallback`, {
        type: r.fallbackType,
        value: r.fallbackValue,
      });
    }
  }

  for (const ivr of input.ivrMenus) {
    const node = `ivr:${ivr.slug}`;
    if (!edges.has(node)) edges.set(node, []);
    if (ivr.greetingAssetId && !audioSet.has(ivr.greetingAssetId)) {
      errors.push(`IVR '${ivr.name}': greeting audio asset does not exist.`);
    }
    validateDest(`IVR '${ivr.name}' invalid target`, {
      type: ivr.invalidDestType,
      value: ivr.invalidDestValue,
    });
    addEdge(node, { type: ivr.invalidDestType, value: ivr.invalidDestValue });

    validateDest(`IVR '${ivr.name}' timeout target`, {
      type: ivr.timeoutDestType,
      value: ivr.timeoutDestValue,
    });
    addEdge(node, { type: ivr.timeoutDestType, value: ivr.timeoutDestValue });

    for (const opt of ivr.options) {
      validateDest(`IVR '${ivr.name}' digit '${opt.digit}'`, {
        type: opt.destinationType,
        value: opt.destinationValue,
      });
      addEdge(node, { type: opt.destinationType, value: opt.destinationValue });
    }
  }

  for (const rg of input.ringGroups) {
    const node = `ringgroup:${rg.slug}`;
    if (!edges.has(node)) edges.set(node, []);
    if (rg.members.length === 0) {
      errors.push(`Ring group '${rg.name}': must include at least one member extension.`);
    }
    for (const extNum of rg.members) {
      if (!extSet.has(extNum)) {
        errors.push(`Ring group '${rg.name}': member extension '${extNum}' does not exist.`);
      }
    }
    validateDest(`Ring group '${rg.name}' fallback`, {
      type: rg.fallbackType,
      value: rg.fallbackValue,
    });
    addEdge(node, { type: rg.fallbackType, value: rg.fallbackValue });
  }

  for (const q of input.queues) {
    const node = `queue:${q.slug}`;
    if (!edges.has(node)) edges.set(node, []);
    for (const extNum of q.members) {
      if (!extSet.has(extNum)) {
        errors.push(`Queue '${q.name}': agent extension '${extNum}' does not exist.`);
      }
    }
    validateDest(`Queue '${q.name}' overflow`, {
      type: q.overflowType,
      value: q.overflowValue,
    });
    addEdge(node, { type: q.overflowType, value: q.overflowValue });
  }

  for (const s of input.schedules) {
    const node = `schedule:${s.slug}`;
    if (!edges.has(node)) edges.set(node, []);
    validateDest(`Schedule '${s.name}' open target`, {
      type: s.openDestType,
      value: s.openDestValue,
    });
    addEdge(node, { type: s.openDestType, value: s.openDestValue });

    validateDest(`Schedule '${s.name}' closed target`, {
      type: s.closedDestType,
      value: s.closedDestValue,
    });
    addEdge(node, { type: s.closedDestType, value: s.closedDestValue });
  }

  // 3-color DFS cycle detection (0=unvisited, 1=visiting, 2=done)
  const color = new Map<string, number>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const seenCycleKeys = new Set<string>();

  const dfs = (u: string) => {
    color.set(u, 1);
    stack.push(u);
    for (const v of edges.get(u) ?? []) {
      const state = color.get(v) ?? 0;
      if (state === 1) {
        const idx = stack.indexOf(v);
        const cycle = [...stack.slice(idx), v];
        const key = cycle.join("->");
        if (!seenCycleKeys.has(key)) {
          seenCycleKeys.add(key);
          cycles.push(cycle);
          errors.push(`Routing loop detected: ${cycle.join(" -> ")}.`);
        }
      } else if (state === 0 && edges.has(v)) {
        dfs(v);
      }
    }
    stack.pop();
    color.set(u, 2);
  };

  for (const node of edges.keys()) {
    if ((color.get(node) ?? 0) === 0) {
      dfs(node);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    cycles,
  };
}
