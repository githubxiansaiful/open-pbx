import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError } from "@/lib/api-response";
import { hasPermission } from "@/lib/rbac";
import { getClientIp, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import {
  buildProtectedRangeAudioResponse,
  resolveSafeVoicemailPath,
} from "@/server/media-sync";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const result = await requireApiAuth(req);
  if (!result.ok) return result.response;

  const { auth, requestId } = result;
  const canReadAll = hasPermission(auth.role, "voicemail:read:all");
  const canReadOwn = hasPermission(auth.role, "voicemail:read:own");

  if (!canReadAll && !canReadOwn) {
    await writeAuditLog({
      companyId: auth.company.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: "voicemail.play",
      targetType: "VoicemailMessage",
      result: "DENIED",
      correlationId: requestId,
      ipAddress: getClientIp(req.headers),
      metadata: { reason: "role_lacks_voicemail_permission", role: auth.role },
    });
    return apiError("FORBIDDEN", "Not authorized to stream voicemails.", 403, requestId);
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return apiError("VALIDATION_ERROR", "Invalid voicemail identifier.", 400, requestId);
  }

  const vm = await prisma.voicemailMessage.findFirst({
    where: { id, companyId: auth.company.id, deletedAt: null },
  });
  if (!vm) {
    return apiError("NOT_FOUND", "Voicemail message not found.", 404, requestId);
  }

  if (!canReadAll && vm.mailbox !== auth.extensionNumber) {
    await writeAuditLog({
      companyId: auth.company.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: "voicemail.play",
      targetType: "VoicemailMessage",
      targetId: vm.storageId,
      result: "DENIED",
      correlationId: requestId,
      ipAddress: getClientIp(req.headers),
      metadata: {
        reason: "cross_mailbox_access_denied",
        requestedMailbox: vm.mailbox,
        actorExtension: auth.extensionNumber,
      },
    });
    return apiError("FORBIDDEN", "You may only play voicemails from your own mailbox.", 403, requestId);
  }

  const filePath = resolveSafeVoicemailPath(vm.mailbox, vm.folder, vm.spoolMsgNum, "wav");
  const rangeHeader = req.headers.get("range");

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "voicemail.play",
    targetType: "VoicemailMessage",
    targetId: vm.storageId,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: {
      mailbox: vm.mailbox,
      hasRangeHeader: Boolean(rangeHeader),
    },
  });

  return buildProtectedRangeAudioResponse(filePath, rangeHeader, `${vm.storageId}.wav`);
}
