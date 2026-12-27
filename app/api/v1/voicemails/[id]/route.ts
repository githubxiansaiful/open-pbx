import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { hasPermission } from "@/lib/rbac";
import { updateVoicemailSchema } from "@/lib/validation";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import { removeVoicemailSpoolFiles } from "@/server/media-sync";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const result = await requireApiAuth(req);
  if (!result.ok) return result.response;

  const { auth, requestId } = result;
  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin mutation blocked.", 403, requestId);
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return apiError("VALIDATION_ERROR", "Invalid voicemail identifier.", 400, requestId);
  }

  const canReadAll = hasPermission(auth.role, "voicemail:read:all");
  const canReadOwn = hasPermission(auth.role, "voicemail:read:own");
  if (!canReadAll && !canReadOwn) {
    return apiError("FORBIDDEN", "Not authorized to update voicemails.", 403, requestId);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("VALIDATION_ERROR", "Invalid JSON payload.", 400, requestId);
  }

  const parsed = updateVoicemailSchema.safeParse(body);
  if (!parsed.success) {
    return apiError("VALIDATION_ERROR", "Invalid voicemail update payload.", 400, requestId);
  }

  const existing = await prisma.voicemailMessage.findFirst({
    where: { id, companyId: auth.company.id, deletedAt: null },
  });
  if (!existing) {
    return apiError("NOT_FOUND", "Voicemail message not found.", 404, requestId);
  }

  if (!canReadAll && existing.mailbox !== auth.extensionNumber) {
    return apiError("FORBIDDEN", "You may only access your own voicemail mailbox.", 403, requestId);
  }

  const updated = await prisma.voicemailMessage.update({
    where: { id },
    data: {
      isListened: parsed.data.isListened,
      listenedAt: parsed.data.isListened ? new Date() : null,
    },
  });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "voicemail.update",
    targetType: "VoicemailMessage",
    targetId: updated.storageId,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { mailbox: updated.mailbox, isListened: updated.isListened },
  });

  return apiOk(
    {
      id: updated.id,
      storageId: updated.storageId,
      isListened: updated.isListened,
      listenedAt: updated.listenedAt?.toISOString() ?? null,
    },
    requestId,
  );
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const result = await requireApiAuth(req);
  if (!result.ok) return result.response;

  const { auth, requestId } = result;
  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin mutation blocked.", 403, requestId);
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return apiError("VALIDATION_ERROR", "Invalid voicemail identifier.", 400, requestId);
  }

  const isAdmin = auth.role === "ADMIN";
  const canReadOwn = hasPermission(auth.role, "voicemail:read:own");
  if (!isAdmin && !canReadOwn) {
    return apiError("FORBIDDEN", "Not authorized to delete voicemails.", 403, requestId);
  }

  const existing = await prisma.voicemailMessage.findFirst({
    where: { id, companyId: auth.company.id, deletedAt: null },
  });
  if (!existing) {
    return apiError("NOT_FOUND", "Voicemail message not found.", 404, requestId);
  }

  if (!isAdmin && existing.mailbox !== auth.extensionNumber) {
    return apiError("FORBIDDEN", "You may only delete messages from your own mailbox.", 403, requestId);
  }

  const bytesReclaimed = removeVoicemailSpoolFiles(existing);
  await prisma.voicemailMessage.update({
    where: { id: existing.id },
    data: { deletedAt: new Date() },
  });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "voicemail.delete",
    targetType: "VoicemailMessage",
    targetId: existing.storageId,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { mailbox: existing.mailbox, bytesReclaimed },
  });

  return apiOk({ deleted: true, storageId: existing.storageId }, requestId);
}
