import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { updateRingGroupSchema } from "@/lib/validation";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import { findDestinationDependents, validateProposedRouteGraph } from "@/server/route-graph";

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
    return apiError("VALIDATION_ERROR", "Invalid ring group identifier.", 400, requestId);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("VALIDATION_ERROR", "Invalid JSON payload.", 400, requestId);
  }

  const parsed = updateRingGroupSchema.safeParse(body);
  if (!parsed.success) {
    return apiError("VALIDATION_ERROR", "Invalid ring group update fields.", 400, requestId, {
      fieldErrors: parsed.error.flatten().fieldErrors,
    });
  }

  const existing = await prisma.ringGroup.findFirst({
    where: { id, companyId: auth.company.id },
    include: { members: { orderBy: { position: "asc" } } },
  });
  if (!existing) {
    return apiError("NOT_FOUND", "Ring group not found.", 404, requestId);
  }
  if (existing.version !== parsed.data.version) {
    return apiError("CONFLICT", "Ring group was modified concurrently. Refresh and retry.", 409, requestId);
  }

  const data = parsed.data;
  const nextMembers =
    data.members !== undefined
      ? Array.from(new Set(data.members))
      : existing.members.map((m) => m.extensionNumber);
  const nextFallbackType = data.fallbackType ?? existing.fallbackType;
  const nextFallbackValue =
    nextFallbackType === "HANGUP"
      ? null
      : data.fallbackValue !== undefined
        ? data.fallbackValue
        : existing.fallbackValue;

  const graphCheck = await validateProposedRouteGraph(auth.company.id, (g) => ({
    ...g,
    ringGroups: g.ringGroups.map((rg) =>
      rg.id === id
        ? {
            id,
            name: data.name ?? existing.name,
            slug: existing.slug,
            members: nextMembers,
            fallbackType: nextFallbackType,
            fallbackValue: nextFallbackValue,
            enabled: data.enabled ?? existing.enabled,
          }
        : rg,
    ),
  }));
  if (!graphCheck.valid) {
    return apiError("VALIDATION_ERROR", graphCheck.errors[0], 400, requestId, {
      errors: graphCheck.errors,
    });
  }

  const updated = await prisma.$transaction(async (tx) => {
    if (data.members !== undefined) {
      await tx.ringGroupMember.deleteMany({ where: { ringGroupId: id } });
      await tx.ringGroupMember.createMany({
        data: nextMembers.map((extensionNumber, idx) => ({
          ringGroupId: id,
          extensionNumber,
          position: idx,
        })),
      });
    }

    return tx.ringGroup.update({
      where: { id },
      data: {
        name: data.name ?? existing.name,
        strategy: data.strategy ?? existing.strategy,
        ringTimeoutSeconds: data.ringTimeoutSeconds ?? existing.ringTimeoutSeconds,
        fallbackType: nextFallbackType,
        fallbackValue: nextFallbackValue,
        enabled: data.enabled ?? existing.enabled,
        version: { increment: 1 },
      },
      include: { members: { orderBy: { position: "asc" } } },
    });
  });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "ring_groups.update",
    targetType: "RingGroup",
    targetId: updated.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { slug: updated.slug, version: updated.version, members: nextMembers },
  });

  return apiOk(
    {
      id: updated.id,
      name: updated.name,
      slug: updated.slug,
      strategy: updated.strategy,
      ringTimeoutSeconds: updated.ringTimeoutSeconds,
      members: updated.members.map((m) => m.extensionNumber),
      fallbackType: updated.fallbackType,
      fallbackValue: updated.fallbackValue,
      enabled: updated.enabled,
      version: updated.version,
      updatedAt: updated.updatedAt.toISOString(),
    },
    requestId,
  );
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
    return apiError("VALIDATION_ERROR", "Invalid ring group identifier.", 400, requestId);
  }

  const existing = await prisma.ringGroup.findFirst({
    where: { id, companyId: auth.company.id },
  });
  if (!existing) {
    return apiError("NOT_FOUND", "Ring group not found.", 404, requestId);
  }

  const refs = await findDestinationDependents(auth.company.id, "RING_GROUP", existing.slug);
  if (refs.length > 0) {
    return apiError(
      "CONFLICT",
      `Cannot delete ring group '${existing.name}': still referenced by ${refs.join(", ")}.`,
      409,
      requestId,
    );
  }

  await prisma.ringGroup.delete({ where: { id } });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "ring_groups.delete",
    targetType: "RingGroup",
    targetId: existing.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { slug: existing.slug },
  });

  return apiOk({ deleted: true, slug: existing.slug }, requestId);
}
