import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { updateInboundRouteSchema } from "@/lib/validation";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import { validateProposedRouteGraph } from "@/server/route-graph";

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
    return apiError("VALIDATION_ERROR", "Invalid inbound route ID.", 400, requestId);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("VALIDATION_ERROR", "Invalid JSON payload.", 400, requestId);
  }

  const parsed = updateInboundRouteSchema.safeParse(body);
  if (!parsed.success) {
    return apiError("VALIDATION_ERROR", "Invalid inbound route update fields.", 400, requestId);
  }

  const existing = await prisma.inboundRoute.findFirst({
    where: { id, companyId: auth.company.id },
  });
  if (!existing) {
    return apiError("NOT_FOUND", "Inbound route not found.", 404, requestId);
  }

  const { version, ...rest } = parsed.data;
  const nextDestType = rest.destinationType ?? existing.destinationType;
  const nextDestVal =
    nextDestType === "HANGUP" ? "hangup" : rest.destinationValue ?? existing.destinationValue;
  const nextFallbackType = rest.fallbackType ?? existing.fallbackType;
  const nextFallbackVal =
    nextFallbackType === "HANGUP"
      ? null
      : rest.fallbackValue !== undefined
        ? rest.fallbackValue
        : existing.fallbackValue;

  const graphCheck = await validateProposedRouteGraph(auth.company.id, (g) => ({
    ...g,
    inboundRoutes: g.inboundRoutes.map((r) =>
      r.id === id
        ? {
            id,
            name: rest.name ?? existing.name,
            destinationType: nextDestType,
            destinationValue: nextDestVal,
            fallbackType: nextFallbackType,
            fallbackValue: nextFallbackVal,
            enabled: rest.enabled ?? existing.enabled,
          }
        : r,
    ),
  }));
  if (!graphCheck.valid) {
    return apiError("VALIDATION_ERROR", graphCheck.errors[0], 400, requestId, {
      errors: graphCheck.errors,
    });
  }

  const updatedCount = await prisma.inboundRoute.updateMany({
    where: { id, companyId: auth.company.id, version },
    data: {
      ...rest,
      destinationValue: nextDestVal,
      fallbackValue: nextFallbackVal,
      version: { increment: 1 },
    },
  });

  if (updatedCount.count === 0) {
    return apiError("CONFLICT", "Inbound route not found or stale version.", 409, requestId);
  }

  const fresh = await prisma.inboundRoute.findUniqueOrThrow({ where: { id } });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "routes.inbound.update",
    targetType: "InboundRoute",
    targetId: fresh.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { didPattern: fresh.didPattern, enabled: fresh.enabled, version: fresh.version },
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
    return apiError("VALIDATION_ERROR", "Invalid inbound route ID.", 400, requestId);
  }

  const existing = await prisma.inboundRoute.findFirst({
    where: { id, companyId: auth.company.id },
  });
  if (!existing) {
    return apiError("NOT_FOUND", "Inbound route not found.", 404, requestId);
  }

  await prisma.inboundRoute.delete({ where: { id: existing.id } });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "routes.inbound.delete",
    targetType: "InboundRoute",
    targetId: existing.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { didPattern: existing.didPattern },
  });

  return apiOk({ deleted: true }, requestId);
}
