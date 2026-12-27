import fs from "node:fs";
import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import {
  AudioValidationError,
  MAX_AUDIO_UPLOAD_BYTES,
  generateAudioStorageKey,
  sanitizeOriginalFilename,
  validateAndConvertWav,
} from "@/lib/audio-converter";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import { resolveSafeAudioFilePath } from "@/server/route-graph";
import { computeStorageBreakdown } from "@/server/operations";

const SAFE_NAME_RE = /^[A-Za-z0-9 ._'-]{2,80}$/;

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, "pbx:read");
  if (!result.ok) return result.response;

  const assets = await prisma.audioAsset.findMany({
    where: { companyId: result.auth.company.id },
    include: {
      _count: { select: { ivrMenus: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  return apiOk(
    {
      assets: assets.map((a) => ({
        id: a.id,
        name: a.name,
        description: a.description,
        storageKey: a.storageKey,
        originalFilename: a.originalFilename,
        mimeType: a.mimeType,
        originalSizeBytes: a.originalSizeBytes,
        convertedSizeBytes: a.convertedSizeBytes,
        durationMs: a.durationMs,
        sampleRate: a.sampleRate,
        channels: a.channels,
        sha256: a.sha256,
        usedByIvrCount: a._count.ivrMenus,
        createdAt: a.createdAt.toISOString(),
      })),
    },
    result.requestId,
  );
}

export async function POST(req: NextRequest) {
  const result = await requireApiAuth(req, "pbx:write");
  if (!result.ok) return result.response;

  const { auth, requestId } = result;
  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin upload blocked.", 403, requestId);
  }

  const contentLength = Number(req.headers.get("content-length") ?? "0");
  if (contentLength > MAX_AUDIO_UPLOAD_BYTES + 128 * 1024) {
    return apiError("PAYLOAD_TOO_LARGE", "Audio upload exceeds maximum 5 MB size limit.", 413, requestId);
  }

  // Storage quota enforcement
  const companyQuota = await prisma.company.findUnique({
    where: { id: auth.company.id },
    select: { storageQuotaMb: true },
  });
  const storageStats = computeStorageBreakdown(companyQuota?.storageQuotaMb ?? 1024);
  if (storageStats.quota.status === "exceeded") {
    return apiError(
      "PAYLOAD_TOO_LARGE",
      `Company media storage quota (${companyQuota?.storageQuotaMb ?? 1024} MB) is exceeded. Run retention cleanup or raise quota.`,
      413,
      requestId,
    );
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return apiError("VALIDATION_ERROR", "Upload must be multipart/form-data.", 400, requestId);
  }

  const file = form.get("file");
  const rawName = String(form.get("name") ?? "").trim();
  const rawDesc = String(form.get("description") ?? "").trim();

  if (!(file instanceof File)) {
    return apiError("VALIDATION_ERROR", "Audio file field 'file' is required.", 400, requestId);
  }
  if (!SAFE_NAME_RE.test(rawName)) {
    return apiError(
      "VALIDATION_ERROR",
      "Prompt name must be 2–80 safe characters (letters, numbers, spaces, hyphens, periods).",
      400,
      requestId,
    );
  }
  if (rawDesc.length > 200) {
    return apiError("VALIDATION_ERROR", "Description must be 200 characters or fewer.", 400, requestId);
  }

  const arrayBuf = await file.arrayBuffer();
  const rawBuffer = Buffer.from(arrayBuf);
  const safeFilename = sanitizeOriginalFilename(file.name);

  let converted;
  try {
    converted = validateAndConvertWav(rawBuffer, file.type || "audio/wav");
  } catch (err) {
    if (err instanceof AudioValidationError) {
      const status =
        err.code === "PAYLOAD_TOO_LARGE"
          ? 413
          : err.code === "UNSUPPORTED_MEDIA_TYPE"
            ? 415
            : 400;
      const apiCode =
        err.code === "PAYLOAD_TOO_LARGE"
          ? "PAYLOAD_TOO_LARGE"
          : err.code === "UNSUPPORTED_MEDIA_TYPE"
            ? "UNSUPPORTED_MEDIA_TYPE"
            : "VALIDATION_ERROR";
      await writeAuditLog({
        companyId: auth.company.id,
        actorUserId: auth.user.id,
        actorEmail: auth.user.email,
        action: "audio.upload",
        targetType: "AudioAsset",
        result: "DENIED",
        correlationId: requestId,
        ipAddress: getClientIp(req.headers),
        metadata: { filename: safeFilename, reason: err.code, message: err.message },
      });
      return apiError(apiCode, err.message, status, requestId);
    }
    return apiError("VALIDATION_ERROR", "Failed to validate or convert audio.", 400, requestId);
  }

  const storageKey = generateAudioStorageKey();
  const wavPath = resolveSafeAudioFilePath(storageKey, "wav");
  const ulawPath = resolveSafeAudioFilePath(storageKey, "ulaw");

  try {
    fs.writeFileSync(wavPath, converted.wavBuffer, { mode: 0o644 });
    fs.writeFileSync(ulawPath, converted.ulawBuffer, { mode: 0o644 });

    const created = await prisma.audioAsset.create({
      data: {
        companyId: auth.company.id,
        instanceId: (process.env.PBX_INSTANCE_ID ?? "gta-pbx-lab").trim(),
        name: rawName,
        description: rawDesc || null,
        storageKey,
        originalFilename: safeFilename,
        mimeType: "audio/wav",
        originalSizeBytes: rawBuffer.length,
        convertedSizeBytes: converted.wavBuffer.length,
        durationMs: converted.durationMs,
        sampleRate: converted.sampleRate,
        channels: converted.channels,
        sha256: converted.sha256,
        uploadedByUserId: auth.user.id,
      },
    });

    await writeAuditLog({
      companyId: auth.company.id,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      action: "audio.upload",
      targetType: "AudioAsset",
      targetId: created.id,
      result: "SUCCESS",
      correlationId: requestId,
      ipAddress: getClientIp(req.headers),
      metadata: {
        name: created.name,
        storageKey: created.storageKey,
        durationMs: created.durationMs,
        originalSizeBytes: created.originalSizeBytes,
        convertedSizeBytes: created.convertedSizeBytes,
      },
    });

    return apiOk(
      {
        id: created.id,
        name: created.name,
        description: created.description,
        storageKey: created.storageKey,
        originalFilename: created.originalFilename,
        mimeType: created.mimeType,
        originalSizeBytes: created.originalSizeBytes,
        convertedSizeBytes: created.convertedSizeBytes,
        durationMs: created.durationMs,
        sampleRate: created.sampleRate,
        channels: created.channels,
        sha256: created.sha256,
        usedByIvrCount: 0,
        createdAt: created.createdAt.toISOString(),
      },
      requestId,
      201,
    );
  } catch (err) {
    fs.rmSync(wavPath, { force: true });
    fs.rmSync(ulawPath, { force: true });
    throw err;
  }
}
