import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { prisma } from "@/server/db";
import { hasAnyPermission, hasPermission } from "@/lib/rbac";
import { syncRecordingsFromSpool } from "@/server/media-sync";
import { RecordingsView } from "@/components/pbx/recordings-view";
import { PermissionDeniedState, Skeleton } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "Call Recordings",
};

async function RecordingsContent() {
  const session = await getCurrentSession();
  if (!session) redirect("/login");

  if (!hasAnyPermission(session.role, ["recordings:read:all", "recordings:read:own"])) {
    return (
      <PermissionDeniedState
        role={session.role}
        requiredScope="recordings:read:own or recordings:read:all"
      />
    );
  }

  await syncRecordingsFromSpool(session.company.id);

  const canReadAll = hasPermission(session.role, "recordings:read:all");
  const canReadRetention = hasPermission(session.role, "retention:read");

  const [company, rows, runs] = await Promise.all([
    prisma.company.findUniqueOrThrow({
      where: { id: session.company.id },
      select: {
        recordingEnabled: true,
        recordingConsentRequired: true,
        retentionDays: true,
      },
    }),
    !canReadAll && !session.extensionNumber
      ? Promise.resolve([])
      : prisma.recording.findMany({
          where: {
            companyId: session.company.id,
            deletedAt: null,
            ...(!canReadAll && session.extensionNumber
              ? {
                  OR: [
                    { callerNumber: session.extensionNumber },
                    { calleeNumber: session.extensionNumber },
                  ],
                }
              : {}),
          },
          orderBy: { recordedAt: "desc" },
          take: 200,
        }),
    canReadRetention
      ? prisma.retentionJobRun.findMany({
          where: { companyId: session.company.id },
          orderBy: { createdAt: "desc" },
          take: 20,
        })
      : Promise.resolve([]),
  ]);

  return (
    <RecordingsView
      initialRecordings={rows.map((r) => ({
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
      }))}
      initialPolicy={company}
      initialRuns={runs.map((run) => ({
        id: run.id,
        mode: run.mode,
        retentionDays: run.retentionDays,
        cutoffAt: run.cutoffAt.toISOString(),
        recordingsMatched: run.recordingsMatched,
        recordingsDeleted: run.recordingsDeleted,
        voicemailsMatched: run.voicemailsMatched,
        voicemailsDeleted: run.voicemailsDeleted,
        bytesReclaimed: Number(run.bytesReclaimed),
        actorEmail: run.actorEmail,
        createdAt: run.createdAt.toISOString(),
      }))}
      canDelete={hasPermission(session.role, "recordings:write")}
      canRunRetention={hasPermission(session.role, "retention:write")}
    />
  );
}

export default function RecordingsPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <RecordingsContent />
    </Suspense>
  );
}
