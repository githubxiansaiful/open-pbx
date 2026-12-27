import fs from "node:fs";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import { resolveSafeAudioFilePath } from "@/server/route-graph";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const result = await requireApiAuth(req, "pbx:read");
  if (!result.ok) return result.response;

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return apiError("VALIDATION_ERROR", "Invalid audio asset ID.", 400, result.requestId);
  }

  const asset = await prisma.audioAsset.findFirst({
    where: { id, companyId: result.auth.company.id },
  });
  if (!asset) {
    return apiError("NOT_FOUND", "Audio asset not found.", 404, result.requestId);
  }

  const wavPath = resolveSafeAudioFilePath(asset.storageKey, "wav");
  if (!fs.existsSync(wavPath)) {
    return apiError("NOT_FOUND", "Converted audio file is missing on storage.", 404, result.requestId);
  }

  const bytes = fs.readFileSync(wavPath);
  return new NextResponse(bytes, {
    status: 200,
    headers: {
      "Content-Type": "audio/wav",
      "Content-Length": String(bytes.length),
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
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
    return apiError("VALIDATION_ERROR", "Invalid audio asset ID.", 400, requestId);
  }

  const existing = await prisma.audioAsset.findFirst({
    where: { id, companyId: auth.company.id },
    include: { ivrMenus: { select: { name: true } } },
  });
  if (!existing) {
    return apiError("NOT_FOUND", "Audio asset not found.", 404, requestId);
  }

  if (existing.ivrMenus.length > 0) {
    return apiError(
      "CONFLICT",
      `Cannot delete audio prompt '${existing.name}': referenced by IVR menu(s) ${existing.ivrMenus.map((i) => i.name).join(", ")}.`,
      409,
      requestId,
    );
  }

  await prisma.audioAsset.delete({ where: { id: existing.id } });
  fs.rmSync(resolveSafeAudioFilePath(existing.storageKey, "wav"), { force: true });
  fs.rmSync(resolveSafeAudioFilePath(existing.storageKey, "ulaw"), { force: true });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "audio.delete",
    targetType: "AudioAsset",
    targetId: existing.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { name: existing.name, storageKey: existing.storageKey },
  });

  return apiOk({ deleted: true, id: existing.id }, requestId);
}
