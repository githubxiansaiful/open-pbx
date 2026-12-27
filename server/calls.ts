import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import type { RoleName } from "@/lib/rbac";
import type { CallDirectionValue, CallDispositionValue } from "@/packages/contracts/pbx";

export interface CallLegDto {
  id: string;
  uniqueId: string;
  channel: string;
  dstChannel: string | null;
  src: string;
  dst: string;
  dcontext: string | null;
  lastApp: string | null;
  rawDisposition: string;
  startedAt: string;
  answeredAt: string | null;
  endedAt: string | null;
  durationSeconds: number;
  billableSeconds: number;
}

export interface CallSessionDto {
  id: string;
  instanceId: string;
  linkedId: string;
  direction: CallDirectionValue;
  disposition: CallDispositionValue;
  callerNumber: string;
  callerName: string | null;
  calleeNumber: string;
  startedAt: string;
  answeredAt: string | null;
  endedAt: string | null;
  durationSeconds: number;
  billableSeconds: number;
  legCount: number;
  legs: CallLegDto[];
}

export interface OverviewCallMetrics {
  totalLinkedCalls: number;
  answeredCount: number;
  voicemailCount: number;
  missedCount: number;
  abandonedCount: number;
  failedCount: number;
  inboundCount: number;
  outboundCount: number;
  internalCount: number;
  avgDurationSeconds: number;
  dispositionBreakdown: Array<{
    disposition: string;
    count: number;
  }>;
  recentCalls: CallSessionDto[];
}

export function buildRoleScopedCallWhere(
  companyId: string,
  role: RoleName,
  extensionNumber: string | null,
): Prisma.CallSessionWhereInput {
  if (role === "AGENT") {
    if (!extensionNumber) {
      // Agent without assigned extension sees no calls
      return { companyId, id: "00000000-0000-0000-0000-000000000000" };
    }
    return {
      companyId,
      OR: [{ callerNumber: extensionNumber }, { calleeNumber: extensionNumber }],
    };
  }
  return { companyId };
}

function serializeSession(row: {
  id: string;
  instanceId: string;
  linkedId: string;
  direction: string;
  disposition: string;
  callerNumber: string;
  callerName: string | null;
  calleeNumber: string;
  startedAt: Date;
  answeredAt: Date | null;
  endedAt: Date | null;
  durationSeconds: number;
  billableSeconds: number;
  legCount: number;
  legs?: Array<{
    id: string;
    uniqueId: string;
    channel: string;
    dstChannel: string | null;
    src: string;
    dst: string;
    dcontext: string | null;
    lastApp: string | null;
    rawDisposition: string;
    startedAt: Date;
    answeredAt: Date | null;
    endedAt: Date | null;
    durationSeconds: number;
    billableSeconds: number;
  }>;
}): CallSessionDto {
  return {
    id: row.id,
    instanceId: row.instanceId,
    linkedId: row.linkedId,
    direction: row.direction as CallDirectionValue,
    disposition: row.disposition as CallDispositionValue,
    callerNumber: row.callerNumber,
    callerName: row.callerName,
    calleeNumber: row.calleeNumber,
    startedAt: row.startedAt.toISOString(),
    answeredAt: row.answeredAt?.toISOString() ?? null,
    endedAt: row.endedAt?.toISOString() ?? null,
    durationSeconds: row.durationSeconds,
    billableSeconds: row.billableSeconds,
    legCount: row.legCount,
    legs: (row.legs ?? []).map((l) => ({
      id: l.id,
      uniqueId: l.uniqueId,
      channel: l.channel,
      dstChannel: l.dstChannel,
      src: l.src,
      dst: l.dst,
      dcontext: l.dcontext,
      lastApp: l.lastApp,
      rawDisposition: l.rawDisposition,
      startedAt: l.startedAt.toISOString(),
      answeredAt: l.answeredAt?.toISOString() ?? null,
      endedAt: l.endedAt?.toISOString() ?? null,
      durationSeconds: l.durationSeconds,
      billableSeconds: l.billableSeconds,
    })),
  };
}

export async function getOverviewCallMetrics(params: {
  companyId: string;
  role: RoleName;
  extensionNumber: string | null;
}): Promise<OverviewCallMetrics> {
  const baseWhere = buildRoleScopedCallWhere(
    params.companyId,
    params.role,
    params.extensionNumber,
  );

  const [dispositionGroups, directionGroups, durationAgg, recentRows] = await Promise.all([
    prisma.callSession.groupBy({
      by: ["disposition"],
      where: baseWhere,
      _count: { _all: true },
    }),
    prisma.callSession.groupBy({
      by: ["direction"],
      where: baseWhere,
      _count: { _all: true },
    }),
    prisma.callSession.aggregate({
      where: baseWhere,
      _avg: { durationSeconds: true },
      _count: { _all: true },
    }),
    prisma.callSession.findMany({
      where: baseWhere,
      include: {
        legs: {
          orderBy: { startedAt: "asc" },
        },
      },
      orderBy: [{ startedAt: "desc" }, { id: "desc" }],
      take: 8,
    }),
  ]);

  const byDisp = new Map<string, number>();
  for (const g of dispositionGroups) {
    byDisp.set(g.disposition, g._count._all);
  }
  const byDir = new Map<string, number>();
  for (const g of directionGroups) {
    byDir.set(g.direction, g._count._all);
  }

  const answeredCount = byDisp.get("ANSWERED") ?? 0;
  const voicemailCount = byDisp.get("VOICEMAIL") ?? 0;
  const missedCount = byDisp.get("MISSED") ?? 0;
  const abandonedCount = byDisp.get("ABANDONED") ?? 0;
  const failedCount = byDisp.get("FAILED") ?? 0;

  return {
    totalLinkedCalls: durationAgg._count._all,
    answeredCount,
    voicemailCount,
    missedCount,
    abandonedCount,
    failedCount,
    inboundCount: byDir.get("INBOUND") ?? 0,
    outboundCount: byDir.get("OUTBOUND") ?? 0,
    internalCount: byDir.get("INTERNAL") ?? 0,
    avgDurationSeconds: Math.round(durationAgg._avg.durationSeconds ?? 0),
    dispositionBreakdown: [
      { disposition: "Answered", count: answeredCount },
      { disposition: "Voicemail", count: voicemailCount },
      { disposition: "Missed", count: missedCount },
      { disposition: "Abandoned", count: abandonedCount },
      { disposition: "Failed", count: failedCount },
    ],
    recentCalls: recentRows.map(serializeSession),
  };
}

const ALLOWED_DISPOSITIONS = new Set([
  "ANSWERED",
  "MISSED",
  "ABANDONED",
  "VOICEMAIL",
  "FAILED",
  "IN_PROGRESS",
]);

const ALLOWED_DIRECTIONS = new Set(["INTERNAL", "INBOUND", "OUTBOUND"]);

export async function listCallHistory(params: {
  companyId: string;
  role: RoleName;
  extensionNumber: string | null;
  limit: number;
  cursor?: string;
  disposition?: string;
  direction?: string;
  q?: string;
}): Promise<{ items: CallSessionDto[]; nextCursor: string | null }> {
  const baseWhere = buildRoleScopedCallWhere(
    params.companyId,
    params.role,
    params.extensionNumber,
  );

  const filters: Prisma.CallSessionWhereInput[] = [baseWhere];

  if (params.disposition && ALLOWED_DISPOSITIONS.has(params.disposition)) {
    filters.push({ disposition: params.disposition as CallDispositionValue });
  }
  if (params.direction && ALLOWED_DIRECTIONS.has(params.direction)) {
    filters.push({ direction: params.direction as CallDirectionValue });
  }
  if (params.q && params.q.trim()) {
    const q = params.q.trim().slice(0, 100);
    filters.push({
      OR: [
        { callerNumber: { contains: q, mode: "insensitive" } },
        { callerName: { contains: q, mode: "insensitive" } },
        { calleeNumber: { contains: q, mode: "insensitive" } },
        { linkedId: { contains: q, mode: "insensitive" } },
      ],
    });
  }

  const rows = await prisma.callSession.findMany({
    where: { AND: filters },
    include: {
      legs: {
        orderBy: { startedAt: "asc" },
      },
    },
    orderBy: [{ startedAt: "desc" }, { id: "desc" }],
    take: params.limit + 1,
    ...(params.cursor ? { cursor: { id: params.cursor }, skip: 1 } : {}),
  });

  const hasMore = rows.length > params.limit;
  const page = hasMore ? rows.slice(0, params.limit) : rows;
  return {
    items: page.map(serializeSession),
    nextCursor: hasMore ? page[page.length - 1]?.id ?? null : null,
  };
}
