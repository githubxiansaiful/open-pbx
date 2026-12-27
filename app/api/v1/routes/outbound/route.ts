import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { createOutboundRouteSchema } from "@/lib/validation";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, "pbx:read");
  if (!result.ok) return result.response;

  const rows = await prisma.outboundRoute.findMany({
    where: { companyId: result.auth.company.id },
    include: {
      primaryTrunk: { select: { id: true, name: true, slug: true, enabled: true } },
      secondaryTrunk: { select: { id: true, name: true, slug: true, enabled: true } },
    },
    orderBy: [{ priority: "asc" }, { name: "asc" }],
  });

  return apiOk(
    {
      routes: rows.map((r) => ({
        id: r.id,
        name: r.name,
        priority: r.priority,
        pattern: r.pattern,
        stripDigits: r.stripDigits,
        prependDigits: r.prependDigits,
        requiredPermission: r.requiredPermission,
        callerIdOverride: r.callerIdOverride,
        primaryTrunkId: r.primaryTrunkId,
        primaryTrunkName: r.primaryTrunk.name,
        primaryTrunkSlug: r.primaryTrunk.slug,
        secondaryTrunkId: r.secondaryTrunkId,
        secondaryTrunkName: r.secondaryTrunk?.name ?? null,
        enabled: r.enabled,
        version: r.version,
        updatedAt: r.updatedAt.toISOString(),
      })),
    },
    result.requestId,
  );
}

export async function POST(req: NextRequest) {
  const result = await requireApiAuth(req, "pbx:write");
  if (!result.ok) return result.response;

  const { auth, requestId } = result;
  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin mutation blocked.", 403, requestId);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("VALIDATION_ERROR", "Invalid JSON payload.", 400, requestId);
  }

  const parsed = createOutboundRouteSchema.safeParse(body);
  if (!parsed.success) {
    return apiError("VALIDATION_ERROR", "Invalid outbound route fields.", 400, requestId, {
      fieldErrors: parsed.error.flatten().fieldErrors,
    });
  }

  const data = parsed.data;
  const primaryTrunk = await prisma.trunk.findFirst({
    where: { id: data.primaryTrunkId, companyId: auth.company.id },
    select: { id: true, name: true, slug: true },
  });
  if (!primaryTrunk) {
    return apiError("VALIDATION_ERROR", "Primary trunk not found.", 400, requestId);
  }

  if (data.secondaryTrunkId) {
    if (data.secondaryTrunkId === data.primaryTrunkId) {
      return apiError(
        "VALIDATION_ERROR",
        "Secondary failover trunk must be different from primary trunk.",
        400,
        requestId,
      );
    }
    const sec = await prisma.trunk.findFirst({
      where: { id: data.secondaryTrunkId, companyId: auth.company.id },
      select: { id: true },
    });
    if (!sec) {
      return apiError("VALIDATION_ERROR", "Secondary trunk not found.", 400, requestId);
    }
  }

  const created = await prisma.outboundRoute.create({
    data: {
      companyId: auth.company.id,
      instanceId: (process.env.PBX_INSTANCE_ID ?? "gta-pbx-lab").trim(),
      name: data.name,
      priority: data.priority,
      pattern: data.pattern,
      stripDigits: data.stripDigits,
      prependDigits: data.prependDigits,
      requiredPermission: data.requiredPermission,
      callerIdOverride: data.callerIdOverride?.trim() || null,
      primaryTrunkId: data.primaryTrunkId,
      secondaryTrunkId: data.secondaryTrunkId ?? null,
      enabled: data.enabled,
    },
    include: {
      primaryTrunk: { select: { name: true, slug: true } },
      secondaryTrunk: { select: { name: true } },
    },
  });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "routes.outbound.create",
    targetType: "OutboundRoute",
    targetId: created.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: {
      pattern: created.pattern,
      requiredPermission: created.requiredPermission,
      primaryTrunk: created.primaryTrunk.slug,
      priority: created.priority,
    },
  });

  return apiOk(
    {
      id: created.id,
      name: created.name,
      priority: created.priority,
      pattern: created.pattern,
      stripDigits: created.stripDigits,
      prependDigits: created.prependDigits,
      requiredPermission: created.requiredPermission,
      callerIdOverride: created.callerIdOverride,
      primaryTrunkId: created.primaryTrunkId,
      primaryTrunkName: created.primaryTrunk.name,
      primaryTrunkSlug: created.primaryTrunk.slug,
      secondaryTrunkId: created.secondaryTrunkId,
      secondaryTrunkName: created.secondaryTrunk?.name ?? null,
      enabled: created.enabled,
      version: created.version,
      updatedAt: created.updatedAt.toISOString(),
    },
    requestId,
    201,
  );
}
