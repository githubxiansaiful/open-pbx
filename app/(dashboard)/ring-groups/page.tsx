import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { prisma } from "@/server/db";
import { hasPermission } from "@/lib/rbac";
import { callAgentConfigValidate } from "@/server/pbx-client";
import { loadDestinationCatalog } from "@/server/flow-options";
import { RingGroupsView } from "@/components/pbx/ring-groups-view";
import { PermissionDeniedState, Skeleton } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "Ring Groups",
};

async function RingGroupsContent() {
  const session = await getCurrentSession();
  if (!session) redirect("/login");
  if (!hasPermission(session.role, "pbx:read")) {
    return <PermissionDeniedState role={session.role} requiredScope="pbx:read" />;
  }

  const [groups, catalog, validation] = await Promise.all([
    prisma.ringGroup.findMany({
      where: { companyId: session.company.id },
      include: { members: { orderBy: { position: "asc" } } },
      orderBy: { name: "asc" },
    }),
    loadDestinationCatalog(session.company.id),
    callAgentConfigValidate(),
  ]);

  return (
    <RingGroupsView
      initialGroups={groups.map((g) => ({
        id: g.id,
        name: g.name,
        slug: g.slug,
        strategy: g.strategy,
        ringTimeoutSeconds: g.ringTimeoutSeconds,
        members: g.members.map((m) => m.extensionNumber),
        fallbackType: g.fallbackType,
        fallbackValue: g.fallbackValue,
        enabled: g.enabled,
        version: g.version,
      }))}
      catalog={catalog}
      initialValidation={validation.data}
      initialAgentReachable={validation.reachable}
      canWrite={hasPermission(session.role, "pbx:write")}
    />
  );
}

export default function RingGroupsPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-52" />
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <RingGroupsContent />
    </Suspense>
  );
}
