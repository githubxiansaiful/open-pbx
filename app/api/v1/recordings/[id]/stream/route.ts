import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError } from "@/lib/api-response";
import { hasPermission } from "@/lib/rbac";
import { getClientIp, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import {
  buildProtectedRangeAudioResponse,
  resolveSafeRecordingPath,
} from "@/server/media-sync";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const result = await requireApiAuth(req);
  if (!result.ok) return result.response;

  const { auth, requestId } = result;
  const canReadAll = hasPermission(auth.role, "recordings:read:all");
  const canReadOwn = hasPermission(auth.role, "recordings:read:own");

  if (!canReadAll && !canReadOwn) {
    return apiError("FORBIDDEN", "Not authorized to stream recordings.", 403, requestId);
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return apiError("VALIDATION_ERROR", "Invalid recording identifier.", 400, requestId);
  }

  const rec = await prisma.recording.findFirst({
    where: { id, companyId: auth.company.id, deletedAt: null },
  });
  if (!rec) {
    return apiError("NOT_FOUND", "Recording not found.", 404, requestId);
  }

  const isParticipant =
    Boolean(auth.extensionNumber) &&
    (rec.callerNumber === auth.extensionNumber || rec.calleeNumber === auth.extensionNumber);

  if (!canReadAll && !isParticipant) {
    await writeAuditLog({
      companyId: auth.company.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: "recording.play",
      targetType: "Recording",
      targetId: rec.storageId,
      result: "DENIED",
      correlationId: requestId,
      ipAddress: getClientIp(req.headers),
      metadata: {
        reason: "non_participant_recording_denied",
        actorExtension: auth.extensionNumber,
      },
    });
    return apiError(
      "FORBIDDEN",
      "You may only play recordings of calls involving your extension.",
      403,
      requestId,
    );
  }

  const filePath = resolveSafeRecordingPath(rec.fileName);
  const rangeHeader = req.headers.get("range");

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "recording.play",
    targetType: "Recording",
    targetId: rec.storageId,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: {
      storageId: rec.storageId,
      hasRangeHeader: Boolean(rangeHeader),
    },
  });

  return buildProtectedRangeAudioResponse(filePath, rangeHeader, `${rec.storageId}.wav`);
}
