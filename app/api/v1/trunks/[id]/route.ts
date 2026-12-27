import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { updateTrunkSchema } from "@/lib/validation";
import { encryptSecret } from "@/lib/crypto";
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
    return apiError("VALIDATION_ERROR", "Invalid trunk ID.", 400, requestId);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("VALIDATION_ERROR", "Invalid JSON payload.", 400, requestId);
  }

  const parsed = updateTrunkSchema.safeParse(body);
  if (!parsed.success) {
    return apiError("VALIDATION_ERROR", "Invalid trunk update fields.", 400, requestId, {
      fieldErrors: parsed.error.flatten().fieldErrors,
    });
  }

  const existing = await prisma.trunk.findFirst({
    where: { id, companyId: auth.company.id },
  });
  if (!existing) {
    return apiError("NOT_FOUND", "Trunk not found.", 404, requestId);
  }

  const { version, secret, username, fromDomain, outboundCallerId, matchIp, ...rest } = parsed.data;

  const updatedCount = await prisma.trunk.updateMany({
    where: { id, companyId: auth.company.id, version },
    data: {
      ...rest,
      ...(username !== undefined ? { username: username.trim() || null } : {}),
      ...(secret !== undefined && secret.trim()
        ? { secretEncrypted: encryptSecret(secret.trim()) }
        : {}),
      ...(fromDomain !== undefined ? { fromDomain: fromDomain.trim() || null } : {}),
      ...(outboundCallerId !== undefined
        ? { outboundCallerId: outboundCallerId.trim() || null }
        : {}),
      ...(matchIp !== undefined ? { matchIp: matchIp.trim() || null } : {}),
      version: { increment: 1 },
    },
  });

  if (updatedCount.count === 0) {
    return apiError(
      "CONFLICT",
      "Trunk was modified by another administrator. Refresh and try again.",
      409,
      requestId,
    );
  }

  const fresh = await prisma.trunk.findUniqueOrThrow({ where: { id } });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "trunks.update",
    targetType: "Trunk",
    targetId: fresh.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: {
      slug: fresh.slug,
      host: fresh.host,
      port: fresh.port,
      enabled: fresh.enabled,
      version: fresh.version,
    },
  });

  return apiOk(
    {
      id: fresh.id,
      name: fresh.name,
      slug: fresh.slug,
      providerType: fresh.providerType,
      host: fresh.host,
      port: fresh.port,
      transport: fresh.transport,
      username: fresh.username,
      hasSecret: Boolean(fresh.secretEncrypted),
      secretMasked: fresh.secretEncrypted ? "••••••••••••" : null,
      fromDomain: fresh.fromDomain,
      outboundCallerId: fresh.outboundCallerId,
      callerIdPolicy: fresh.callerIdPolicy,
      matchIp: fresh.matchIp,
      maxChannels: fresh.maxChannels,
      enabled: fresh.enabled,
      version: fresh.version,
      updatedAt: fresh.updatedAt.toISOString(),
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
    return apiError("VALIDATION_ERROR", "Invalid trunk ID.", 400, requestId);
  }

  const existing = await prisma.trunk.findFirst({
    where: { id, companyId: auth.company.id },
    include: {
      _count: {
        select: {
          inboundRoutes: true,
          primaryOutboundRoutes: true,
          secondaryOutboundRoutes: true,
        },
      },
    },
  });

  if (!existing) {
    return apiError("NOT_FOUND", "Trunk not found.", 404, requestId);
  }

  const refs =
    existing._count.inboundRoutes +
    existing._count.primaryOutboundRoutes +
    existing._count.secondaryOutboundRoutes;
  if (refs > 0) {
    return apiError(
      "CONFLICT",
      `Cannot delete trunk '${existing.name}': it is referenced by ${refs} inbound/outbound route(s). Remove route references first.`,
      409,
      requestId,
    );
  }

  await prisma.trunk.delete({ where: { id: existing.id } });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "trunks.delete",
    targetType: "Trunk",
    targetId: existing.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { slug: existing.slug },
  });

  return apiOk({ deleted: true, slug: existing.slug }, requestId);
}
