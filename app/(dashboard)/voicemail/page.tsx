import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { prisma } from "@/server/db";
import { hasAnyPermission, hasPermission } from "@/lib/rbac";
import { syncVoicemailsFromSpool } from "@/server/media-sync";
import { VoicemailView } from "@/components/pbx/voicemail-view";
import { PermissionDeniedState, Skeleton } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "Voicemail Inbox",
};

async function VoicemailContent() {
  const session = await getCurrentSession();
  if (!session) redirect("/login");

  if (!hasAnyPermission(session.role, ["voicemail:read:all", "voicemail:read:own"])) {
    return (
      <PermissionDeniedState
        role={session.role}
        requiredScope="voicemail:read:own or voicemail:read:all"
      />
    );
  }

  await syncVoicemailsFromSpool(session.company.id);

  const canReadAll = hasPermission(session.role, "voicemail:read:all");
  const rows =
    !canReadAll && !session.extensionNumber
      ? []
      : await prisma.voicemailMessage.findMany({
          where: {
            companyId: session.company.id,
            deletedAt: null,
            ...(!canReadAll && session.extensionNumber
              ? { mailbox: session.extensionNumber }
              : {}),
          },
          orderBy: { recordedAt: "desc" },
          take: 200,
        });

  return (
    <VoicemailView
      initialVoicemails={rows.map((v) => ({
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
      }))}
      canReadAll={canReadAll}
      canDelete={session.role === "ADMIN" || hasPermission(session.role, "voicemail:read:own")}
      assignedExtension={session.extensionNumber}
    />
  );
}

export default function VoicemailPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <VoicemailContent />
    </Suspense>
  );
}
