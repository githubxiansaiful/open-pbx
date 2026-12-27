import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { hasPermission } from "@/lib/rbac";
import { requireApiAuth } from "@/server/auth";
import { syncVoicemailsFromSpool } from "@/server/media-sync";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req);
  if (!result.ok) return result.response;

  const { auth, requestId } = result;
  const canReadAll = hasPermission(auth.role, "voicemail:read:all");
  const canReadOwn = hasPermission(auth.role, "voicemail:read:own");

  if (!canReadAll && !canReadOwn) {
    return apiError(
      "FORBIDDEN",
      "Your role does not have permission to access voicemail messages.",
      403,
      requestId,
    );
  }

  await syncVoicemailsFromSpool(auth.company.id);

  const mailboxParam = req.nextUrl.searchParams.get("mailbox")?.trim() || null;
  const folderParam = req.nextUrl.searchParams.get("folder")?.trim() || null;

  let mailboxFilter: string | undefined;
  if (!canReadAll) {
    if (!auth.extensionNumber) {
      return apiOk({ voicemails: [], unreadCount: 0 }, requestId);
    }
    mailboxFilter = auth.extensionNumber;
  } else if (mailboxParam && /^[1-9]\d{2,5}$/.test(mailboxParam)) {
    mailboxFilter = mailboxParam;
  }

  const rows = await prisma.voicemailMessage.findMany({
    where: {
      companyId: auth.company.id,
      deletedAt: null,
      ...(mailboxFilter ? { mailbox: mailboxFilter } : {}),
      ...(folderParam === "INBOX" || folderParam === "Old" ? { folder: folderParam } : {}),
    },
    orderBy: { recordedAt: "desc" },
    take: 200,
  });

  // Never expose raw spool filesystem paths; expose only opaque storageId + protected stream URL
  return apiOk(
    {
      voicemails: rows.map((v) => ({
        id: v.id,
        storageId: v.storageId,
        mailbox: v.mailbox,
        folder: v.folder,
        callerNumber: v.callerNumber,
        callerName: v.callerName,
        durationSeconds: v.durationSeconds,
        fileSizeBytes: v.fileSizeBytes,
        isListened: v.isListened,
        listenedAt: v.listenedAt?.toISOString() ?? null,
        recordedAt: v.recordedAt.toISOString(),
        streamUrl: `/api/v1/voicemails/${v.id}/stream`,
      })),
      unreadCount: rows.filter((v) => !v.isListened).length,
    },
    requestId,
  );
}
