import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { hasPermission } from "@/lib/rbac";
import { requireApiAuth } from "@/server/auth";
import { syncRecordingsFromSpool } from "@/server/media-sync";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req);
  if (!result.ok) return result.response;

  const { auth, requestId } = result;
  const canReadAll = hasPermission(auth.role, "recordings:read:all");
  const canReadOwn = hasPermission(auth.role, "recordings:read:own");

  if (!canReadAll && !canReadOwn) {
    return apiError("FORBIDDEN", "Not authorized to view call recordings.", 403, requestId);
  }

  await syncRecordingsFromSpool(auth.company.id);

  const company = await prisma.company.findUniqueOrThrow({
    where: { id: auth.company.id },
    select: {
      recordingEnabled: true,
      recordingConsentRequired: true,
      recordingAnnouncementPrompt: true,
      retentionDays: true,
    },
  });

  const search = req.nextUrl.searchParams.get("q")?.trim() || "";

  if (!canReadAll && !auth.extensionNumber) {
    return apiOk({ recordings: [], policy: company }, requestId);
  }

  const rows = await prisma.recording.findMany({
    where: {
      companyId: auth.company.id,
      deletedAt: null,
      ...(!canReadAll && auth.extensionNumber
        ? {
            OR: [
              { callerNumber: auth.extensionNumber },
              { calleeNumber: auth.extensionNumber },
            ],
          }
        : {}),
      ...(search
        ? {
            OR: [
              { callerNumber: { contains: search } },
              { calleeNumber: { contains: search } },
              { storageId: { contains: search } },
            ],
          }
        : {}),
    },
    orderBy: { recordedAt: "desc" },
    take: 200,
  });

  // Never expose raw filesystem paths or internal fileName to browser clients
  return apiOk(
    {
      policy: company,
      recordings: rows.map((r) => ({
        id: r.id,
        storageId: r.storageId,
        callSessionId: r.callSessionId,
        direction: r.direction,
        callerNumber: r.callerNumber,
        calleeNumber: r.calleeNumber,
        consentAnnounced: r.consentAnnounced,
        durationSeconds: r.durationSeconds,
        fileSizeBytes: r.fileSizeBytes,
        recordedAt: r.recordedAt.toISOString(),
        expiresAt: r.expiresAt.toISOString(),
        streamUrl: `/api/v1/recordings/${r.id}/stream`,
      })),
    },
    requestId,
  );
}
