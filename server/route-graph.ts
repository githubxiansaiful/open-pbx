import "server-only";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "@/server/db";
import {
  validateRouteGraph,
  type RouteGraphInput,
  type RouteGraphValidationResult,
} from "@/lib/route-graph";
import type { RouteDestinationKind } from "@/lib/routing-engine";

const STORAGE_KEY_RE = /^prompt_[a-f0-9]{24}$/;

export function getAudioStorageDir(): string {
  const dir = path.resolve(
    /*turbopackIgnore: true*/ process.cwd(),
    (process.env.ASTERISK_SOUNDS_DIR ?? "./storage/asterisk-sounds").trim(),
  );
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function resolveSafeAudioFilePath(storageKey: string, ext: "wav" | "ulaw"): string {
  if (!STORAGE_KEY_RE.test(storageKey)) {
    throw new Error("Invalid audio storage key.");
  }
  const dir = getAudioStorageDir();
  const resolved = path.resolve(/*turbopackIgnore: true*/ dir, `${storageKey}.${ext}`);
  if (!resolved.startsWith(dir + path.sep)) {
    throw new Error("Audio path traversal blocked.");
  }
  return resolved;
}

export async function loadCompanyRouteGraph(companyId: string): Promise<RouteGraphInput> {
  const [extensions, audioAssets, inboundRoutes, ivrMenus, ringGroups, queues, schedules] =
    await Promise.all([
      prisma.extension.findMany({
        where: { companyId },
        select: { number: true },
      }),
      prisma.audioAsset.findMany({
        where: { companyId },
        select: { id: true },
      }),
      prisma.inboundRoute.findMany({
        where: { companyId },
        select: {
          id: true,
          name: true,
          destinationType: true,
          destinationValue: true,
          fallbackType: true,
          fallbackValue: true,
          enabled: true,
        },
      }),
      prisma.ivrMenu.findMany({
        where: { companyId },
        include: { options: true },
      }),
      prisma.ringGroup.findMany({
        where: { companyId },
        include: { members: { orderBy: { position: "asc" } } },
      }),
      prisma.queue.findMany({
        where: { companyId },
        include: { members: true },
      }),
      prisma.businessSchedule.findMany({
        where: { companyId },
      }),
    ]);

  return {
    extensionNumbers: extensions.map((e) => e.number),
    audioAssetIds: audioAssets.map((a) => a.id),
    inboundRoutes,
    ivrMenus: ivrMenus.map((i) => ({
      id: i.id,
      name: i.name,
      slug: i.slug,
      greetingAssetId: i.greetingAssetId,
      invalidDestType: i.invalidDestType,
      invalidDestValue: i.invalidDestValue,
      timeoutDestType: i.timeoutDestType,
      timeoutDestValue: i.timeoutDestValue,
      options: i.options.map((o) => ({
        digit: o.digit,
        destinationType: o.destinationType,
        destinationValue: o.destinationValue,
      })),
      enabled: i.enabled,
    })),
    ringGroups: ringGroups.map((rg) => ({
      id: rg.id,
      name: rg.name,
      slug: rg.slug,
      members: rg.members.map((m) => m.extensionNumber),
      fallbackType: rg.fallbackType,
      fallbackValue: rg.fallbackValue,
      enabled: rg.enabled,
    })),
    queues: queues.map((q) => ({
      id: q.id,
      name: q.name,
      slug: q.slug,
      members: q.members.map((m) => m.extensionNumber),
      overflowType: q.overflowType,
      overflowValue: q.overflowValue,
      enabled: q.enabled,
    })),
    schedules: schedules.map((s) => ({
      id: s.id,
      name: s.name,
      slug: s.slug,
      openDestType: s.openDestType,
      openDestValue: s.openDestValue,
      closedDestType: s.closedDestType,
      closedDestValue: s.closedDestValue,
      enabled: s.enabled,
    })),
  };
}

export async function validateProposedRouteGraph(
  companyId: string,
  mutate: (graph: RouteGraphInput) => RouteGraphInput,
): Promise<RouteGraphValidationResult> {
  const base = await loadCompanyRouteGraph(companyId);
  const next = mutate(base);
  return validateRouteGraph(next);
}

/**
 * Returns human-readable descriptions of every entity referencing a given destination target.
 * Used as a strict delete guard (409 CONFLICT) across Extensions, IVRs, Ring Groups, Queues, and Schedules.
 */
export async function findDestinationDependents(
  companyId: string,
  targetType: Exclude<RouteDestinationKind, "HANGUP">,
  targetValue: string,
): Promise<string[]> {
  const graph = await loadCompanyRouteGraph(companyId);
  const refs: string[] = [];

  const matches = (t: RouteDestinationKind, v: string | null) => {
    if (targetType === "EXTENSION") {
      return (t === "EXTENSION" || t === "VOICEMAIL") && v === targetValue;
    }
    return t === targetType && v === targetValue;
  };

  for (const r of graph.inboundRoutes) {
    if (matches(r.destinationType, r.destinationValue) || matches(r.fallbackType, r.fallbackValue)) {
      refs.push(`Inbound Route "${r.name}"`);
    }
  }
  for (const ivr of graph.ivrMenus) {
    const hit =
      matches(ivr.invalidDestType, ivr.invalidDestValue) ||
      matches(ivr.timeoutDestType, ivr.timeoutDestValue) ||
      ivr.options.some((o) => matches(o.destinationType, o.destinationValue));
    if (hit) refs.push(`IVR "${ivr.name}"`);
  }
  for (const rg of graph.ringGroups) {
    const hit =
      matches(rg.fallbackType, rg.fallbackValue) ||
      (targetType === "EXTENSION" && rg.members.includes(targetValue));
    if (hit) refs.push(`Ring Group "${rg.name}"`);
  }
  for (const q of graph.queues) {
    const hit =
      matches(q.overflowType, q.overflowValue) ||
      (targetType === "EXTENSION" && q.members.includes(targetValue));
    if (hit) refs.push(`Queue "${q.name}"`);
  }
  for (const s of graph.schedules) {
    if (
      matches(s.openDestType, s.openDestValue) ||
      matches(s.closedDestType, s.closedDestValue)
    ) {
      refs.push(`Schedule "${s.name}"`);
    }
  }

  return refs;
}
