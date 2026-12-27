import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiOk } from "@/lib/api-response";
import { requireApiAuth } from "@/server/auth";

const ALLOWED_RESULTS = new Set(["SUCCESS", "FAILURE", "DENIED"]);

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, "audit:read");
  if (!result.ok) {
    return result.response;
  }

  const limitParam = Number(req.nextUrl.searchParams.get("limit") ?? "25");
  const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.trunc(limitParam), 1), 100) : 25;
  const cursor = req.nextUrl.searchParams.get("cursor")?.trim() || undefined;
  const action = req.nextUrl.searchParams.get("action")?.trim().slice(0, 100) || undefined;
  const resultFilter = req.nextUrl.searchParams.get("result")?.trim().toUpperCase();
  const q = req.nextUrl.searchParams.get("q")?.trim().slice(0, 100) || undefined;

  const logs = await prisma.auditLog.findMany({
    where: {
      companyId: result.auth.company.id,
      ...(action ? { action: { contains: action, mode: "insensitive" } } : {}),
      ...(resultFilter && ALLOWED_RESULTS.has(resultFilter) ? { result: resultFilter } : {}),
      ...(q
        ? {
            OR: [
              { action: { contains: q, mode: "insensitive" } },
              { actorEmail: { contains: q, mode: "insensitive" } },
              { targetType: { contains: q, mode: "insensitive" } },
              { correlationId: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });

  const hasMore = logs.length > limit;
  const items = hasMore ? logs.slice(0, limit) : logs;
  const nextCursor = hasMore ? items[items.length - 1]?.id ?? null : null;

  return apiOk(
    {
      items: items.map((entry) => ({
        id: entry.id,
        actorEmail: entry.actorEmail,
        action: entry.action,
        targetType: entry.targetType,
        targetId: entry.targetId,
        result: entry.result,
        correlationId: entry.correlationId,
        ipAddress: entry.ipAddress,
        metadata: entry.metadata,
        createdAt: entry.createdAt.toISOString(),
      })),
      nextCursor,
    },
    result.requestId,
  );
}
