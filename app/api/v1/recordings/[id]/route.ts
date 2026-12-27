import fs from "node:fs";
import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import { resolveSafeRecordingPath } from "@/server/media-sync";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const result = await requireApiAuth(req, "recordings:write");
  if (!result.ok) return result.response;

  const { auth, requestId } = result;
  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin mutation blocked.", 403, requestId);
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return apiError("VALIDATION_ERROR", "Invalid recording identifier.", 400, requestId);
  }

  const existing = await prisma.recording.findFirst({
    where: { id, companyId: auth.company.id, deletedAt: null },
  });
  if (!existing) {
    return apiError("NOT_FOUND", "Recording not found.", 404, requestId);
  }

  let bytesReclaimed = 0;
  try {
    const p = resolveSafeRecordingPath(existing.fileName);
    if (fs.existsSync(p)) {
      bytesReclaimed = fs.statSync(p).size;
      fs.rmSync(p, { force: true });
    }
  } catch {
    // file already missing
  }

  await prisma.recording.update({
    where: { id: existing.id },
    data: { deletedAt: new Date() },
  });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "recording.delete",
    targetType: "Recording",
    targetId: existing.storageId,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { storageId: existing.storageId, bytesReclaimed },
  });

  return apiOk({ deleted: true, storageId: existing.storageId }, requestId);
}
