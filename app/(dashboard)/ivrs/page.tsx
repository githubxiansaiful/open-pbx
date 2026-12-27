import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { prisma } from "@/server/db";
import { hasPermission } from "@/lib/rbac";
import { callAgentConfigValidate } from "@/server/pbx-client";
import { loadDestinationCatalog } from "@/server/flow-options";
import { IvrsView } from "@/components/pbx/ivrs-view";
import { PermissionDeniedState, Skeleton } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "IVR Flow Builder",
};

async function IvrsContent() {
  const session = await getCurrentSession();
  if (!session) redirect("/login");
  if (!hasPermission(session.role, "pbx:read")) {
    return <PermissionDeniedState role={session.role} requiredScope="pbx:read" />;
  }

  const [menus, audioAssets, catalog, validation] = await Promise.all([
    prisma.ivrMenu.findMany({
      where: { companyId: session.company.id },
      include: {
        greetingAsset: { select: { name: true } },
        options: { orderBy: { digit: "asc" } },
      },
      orderBy: { name: "asc" },
    }),
    prisma.audioAsset.findMany({
      where: { companyId: session.company.id },
      select: { id: true, name: true, durationMs: true },
      orderBy: { createdAt: "desc" },
    }),
    loadDestinationCatalog(session.company.id),
    callAgentConfigValidate(),
  ]);

  return (
    <IvrsView
      initialIvrs={menus.map((m) => ({
        id: m.id,
        name: m.name,
        slug: m.slug,
        greetingAssetId: m.greetingAssetId,
        greetingAssetName: m.greetingAsset?.name ?? null,
        builtInPrompt: m.builtInPrompt,
        timeoutSeconds: m.timeoutSeconds,
        maxRetries: m.maxRetries,
        invalidDestType: m.invalidDestType,
        invalidDestValue: m.invalidDestValue,
        timeoutDestType: m.timeoutDestType,
        timeoutDestValue: m.timeoutDestValue,
        enabled: m.enabled,
        version: m.version,
        options: m.options.map((o) => ({
          id: o.id,
          digit: o.digit,
          label: o.label,
          destinationType: o.destinationType,
          destinationValue: o.destinationValue,
        })),
      }))}
      audioAssets={audioAssets}
      catalog={catalog}
      initialValidation={validation.data}
      initialAgentReachable={validation.reachable}
      canWrite={hasPermission(session.role, "pbx:write")}
    />
  );
}

export default function IvrsPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-52" />
          <Skeleton className="h-72 w-full" />
        </div>
      }
    >
      <IvrsContent />
    </Suspense>
  );
}
