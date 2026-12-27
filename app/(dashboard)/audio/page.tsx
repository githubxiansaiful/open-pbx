import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { prisma } from "@/server/db";
import { hasPermission } from "@/lib/rbac";
import { AudioPromptsView } from "@/components/pbx/audio-view";
import { PermissionDeniedState, Skeleton } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "Audio Prompts",
};

async function AudioPromptsContent() {
  const session = await getCurrentSession();
  if (!session) redirect("/login");
  if (!hasPermission(session.role, "pbx:read")) {
    return <PermissionDeniedState role={session.role} requiredScope="pbx:read" />;
  }

  const assets = await prisma.audioAsset.findMany({
    where: { companyId: session.company.id },
    include: { _count: { select: { ivrMenus: true } } },
    orderBy: { createdAt: "desc" },
  });

  return (
    <AudioPromptsView
      initialAssets={assets.map((a) => ({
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
      }))}
      canWrite={hasPermission(session.role, "pbx:write")}
    />
  );
}

export default function AudioPromptsPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-52" />
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <AudioPromptsContent />
    </Suspense>
  );
}
