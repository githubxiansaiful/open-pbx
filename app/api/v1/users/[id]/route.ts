import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { updateUserSchema } from "@/lib/validation";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const result = await requireApiAuth(req, "users:write");
  if (!result.ok) {
    return result.response;
  }

  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin mutation blocked.", 403, result.requestId);
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return apiError("VALIDATION_ERROR", "Invalid user identifier.", 400, result.requestId);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("VALIDATION_ERROR", "Invalid JSON payload.", 400, result.requestId);
  }

  const parsed = updateUserSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(
      "VALIDATION_ERROR",
      "Invalid user update fields.",
      400,
      result.requestId,
      { fieldErrors: parsed.error.flatten().fieldErrors },
    );
  }

  const membership = await prisma.membership.findUnique({
    where: {
      userId_companyId: {
        userId: id,
        companyId: result.auth.company.id,
      },
    },
    include: { user: true },
  });

  if (!membership) {
    return apiError("NOT_FOUND", "User not found in this company.", 404, result.requestId);
  }

  const nextRole = parsed.data.role ?? membership.role;
  const nextActive = parsed.data.isActive ?? membership.user.isActive;

  // Prevent removing or deactivating the last active administrator
  if (membership.role === "ADMIN" && (nextRole !== "ADMIN" || !nextActive)) {
    const otherActiveAdmins = await prisma.membership.count({
      where: {
        companyId: result.auth.company.id,
        role: "ADMIN",
        userId: { not: id },
        user: { isActive: true },
      },
    });

    if (otherActiveAdmins === 0) {
      return apiError(
        "CONFLICT",
        "Cannot demote or deactivate the last active administrator.",
        409,
        result.requestId,
      );
    }
  }

  const updated = await prisma.$transaction(async (tx) => {
    const user = await tx.user.update({
      where: { id },
      data: {
        ...(parsed.data.displayName !== undefined ? { displayName: parsed.data.displayName } : {}),
        ...(parsed.data.isActive !== undefined ? { isActive: parsed.data.isActive } : {}),
      },
      select: {
        id: true,
        email: true,
        displayName: true,
        isActive: true,
        lastLoginAt: true,
        createdAt: true,
      },
    });

    const nextExt =
      parsed.data.extensionNumber === undefined
        ? membership.extensionNumber
        : parsed.data.extensionNumber === null || parsed.data.extensionNumber.trim() === ""
          ? null
          : parsed.data.extensionNumber.trim();

    const updatedMembership = await tx.membership.update({
      where: { id: membership.id },
      data: {
        role: nextRole,
        extensionNumber: nextExt,
      },
    });

    if (!nextActive) {
      await tx.session.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }

    return { user, membership: updatedMembership };
  });

  await writeAuditLog({
    companyId: result.auth.company.id,
    actorUserId: result.auth.user.id,
    actorEmail: result.auth.user.email,
    action: "users.update",
    targetType: "User",
    targetId: updated.user.id,
    result: "SUCCESS",
    correlationId: result.requestId,
    ipAddress: getClientIp(req.headers),
    metadata: {
      previousRole: membership.role,
      role: updated.membership.role,
      previousActive: membership.user.isActive,
      isActive: updated.user.isActive,
      extensionNumber: updated.membership.extensionNumber,
    },
  });

  return apiOk(
    {
      id: updated.user.id,
      email: updated.user.email,
      displayName: updated.user.displayName,
      role: updated.membership.role,
      extensionNumber: updated.membership.extensionNumber,
      isActive: updated.user.isActive,
      lastLoginAt: updated.user.lastLoginAt?.toISOString() ?? null,
      createdAt: updated.user.createdAt.toISOString(),
    },
    result.requestId,
  );
}
