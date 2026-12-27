import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { updateOutboundRouteSchema } from "@/lib/validation";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const result = await requireApiAuth(req, "pbx:write");
  if (!result.ok) return result.response;

  const { auth, requestId } = result;
  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin mutation blocked.", 403, requestId);
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return apiError("VALIDATION_ERROR", "Invalid outbound route ID.", 400, requestId);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("VALIDATION_ERROR", "Invalid JSON payload.", 400, requestId);
  }

  const parsed = updateOutboundRouteSchema.safeParse(body);
  if (!parsed.success) {
    return apiError("VALIDATION_ERROR", "Invalid outbound route update fields.", 400, requestId);
  }

  const { version, callerIdOverride, ...rest } = parsed.data;
  const updatedCount = await prisma.outboundRoute.updateMany({
    where: { id, companyId: auth.company.id, version },
    data: {
      ...rest,
      ...(callerIdOverride !== undefined
        ? { callerIdOverride: callerIdOverride?.trim() || null }
        : {}),
      version: { increment: 1 },
    },
  });

  if (updatedCount.count === 0) {
    return apiError("CONFLICT", "Outbound route not found or stale version.", 409, requestId);
  }

  const fresh = await prisma.outboundRoute.findUniqueOrThrow({ where: { id } });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "routes.outbound.update",
    targetType: "OutboundRoute",
    targetId: fresh.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { pattern: fresh.pattern, enabled: fresh.enabled, version: fresh.version },
  });

  return apiOk({ id: fresh.id, version: fresh.version, enabled: fresh.enabled }, requestId);
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const result = await requireApiAuth(req, "pbx:write");
  if (!result.ok) return result.response;

  const { auth, requestId } = result;
  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin mutation blocked.", 403, requestId);
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return apiError("VALIDATION_ERROR", "Invalid outbound route ID.", 400, requestId);
  }

  const existing = await prisma.outboundRoute.findFirst({
    where: { id, companyId: auth.company.id },
  });
  if (!existing) {
    return apiError("NOT_FOUND", "Outbound route not found.", 404, requestId);
  }

  await prisma.outboundRoute.delete({ where: { id: existing.id } });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "routes.outbound.delete",
    targetType: "OutboundRoute",
    targetId: existing.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { pattern: existing.pattern },
  });

  return apiOk({ deleted: true }, requestId);
}
