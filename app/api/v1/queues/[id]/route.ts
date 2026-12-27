import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { updateQueueSchema } from "@/lib/validation";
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
    return apiError("VALIDATION_ERROR", "Invalid queue identifier.", 400, requestId);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("VALIDATION_ERROR", "Invalid JSON payload.", 400, requestId);
  }

  const parsed = updateQueueSchema.safeParse(body);
  if (!parsed.success) {
    return apiError("VALIDATION_ERROR", "Invalid queue update fields.", 400, requestId, {
      fieldErrors: parsed.error.flatten().fieldErrors,
    });
  }

  const existing = await prisma.queue.findFirst({
    where: { id, companyId: auth.company.id },
    include: { members: true },
  });
  if (!existing) {
    return apiError("NOT_FOUND", "Queue not found.", 404, requestId);
  }
  if (existing.version !== parsed.data.version) {
    return apiError("CONFLICT", "Queue was modified concurrently. Refresh and retry.", 409, requestId);
  }

  const data = parsed.data;
  const nextMembers =
    data.members !== undefined
      ? Array.from(new Map(data.members.map((m) => [m.extensionNumber, m])).values())
      : existing.members.map((m) => ({
          extensionNumber: m.extensionNumber,
          penalty: m.penalty,
          paused: m.paused,
        }));

  const nextOverflowType = data.overflowType ?? existing.overflowType;
  const nextOverflowValue =
    nextOverflowType === "HANGUP"
      ? null
      : data.overflowValue !== undefined
        ? data.overflowValue
        : existing.overflowValue;

  const graphCheck = await validateProposedRouteGraph(auth.company.id, (g) => ({
    ...g,
    queues: g.queues.map((q) =>
      q.id === id
        ? {
            id,
            name: data.name ?? existing.name,
            slug: existing.slug,
            members: nextMembers.map((m) => m.extensionNumber),
            overflowType: nextOverflowType,
            overflowValue: nextOverflowValue,
            enabled: data.enabled ?? existing.enabled,
          }
        : q,
    ),
  }));
  if (!graphCheck.valid) {
    return apiError("VALIDATION_ERROR", graphCheck.errors[0], 400, requestId, {
      errors: graphCheck.errors,
    });
  }

  const updated = await prisma.$transaction(async (tx) => {
    if (data.members !== undefined) {
      await tx.queueMember.deleteMany({ where: { queueId: id } });
      if (nextMembers.length > 0) {
        await tx.queueMember.createMany({
          data: nextMembers.map((m) => ({
            queueId: id,
            extensionNumber: m.extensionNumber,
            penalty: m.penalty,
            paused: m.paused,
          })),
        });
      }
    }

    return tx.queue.update({
      where: { id },
      data: {
        name: data.name ?? existing.name,
        strategy: data.strategy ?? existing.strategy,
        timeoutSeconds: data.timeoutSeconds ?? existing.timeoutSeconds,
        maxWaitSeconds: data.maxWaitSeconds ?? existing.maxWaitSeconds,
        maxCallers: data.maxCallers ?? existing.maxCallers,
        wrapupTimeSeconds: data.wrapupTimeSeconds ?? existing.wrapupTimeSeconds,
        joinEmpty: data.joinEmpty ?? existing.joinEmpty,
        overflowType: nextOverflowType,
        overflowValue: nextOverflowValue,
        enabled: data.enabled ?? existing.enabled,
        version: { increment: 1 },
      },
      include: { members: { orderBy: [{ penalty: "asc" }, { extensionNumber: "asc" }] } },
    });
  });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "queues.update",
    targetType: "Queue",
    targetId: updated.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { slug: updated.slug, version: updated.version, agentCount: nextMembers.length },
  });

  return apiOk(
    {
      id: updated.id,
      name: updated.name,
      slug: updated.slug,
      strategy: updated.strategy,
      timeoutSeconds: updated.timeoutSeconds,
      maxWaitSeconds: updated.maxWaitSeconds,
      maxCallers: updated.maxCallers,
      wrapupTimeSeconds: updated.wrapupTimeSeconds,
      joinEmpty: updated.joinEmpty,
      members: updated.members,
      overflowType: updated.overflowType,
      overflowValue: updated.overflowValue,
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
    return apiError("VALIDATION_ERROR", "Invalid queue identifier.", 400, requestId);
  }

  const existing = await prisma.queue.findFirst({
    where: { id, companyId: auth.company.id },
  });
  if (!existing) {
    return apiError("NOT_FOUND", "Queue not found.", 404, requestId);
  }

  const refs = await findDestinationDependents(auth.company.id, "QUEUE", existing.slug);
  if (refs.length > 0) {
    return apiError(
      "CONFLICT",
      `Cannot delete queue '${existing.name}': still referenced by ${refs.join(", ")}.`,
      409,
      requestId,
    );
  }

  await prisma.queue.delete({ where: { id } });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "queues.delete",
    targetType: "Queue",
    targetId: existing.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { slug: existing.slug },
  });

  return apiOk({ deleted: true, slug: existing.slug }, requestId);
}
