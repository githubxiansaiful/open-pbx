import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { prisma } from "@/server/db";
import { hasPermission } from "@/lib/rbac";
import { callAgentConfigValidate } from "@/server/pbx-client";
import { loadDestinationCatalog } from "@/server/flow-options";
import { InboundRoutesView } from "@/components/pbx/inbound-routes-view";
import { PermissionDeniedState, Skeleton } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "Inbound Routes",
};

async function InboundRoutesContent() {
  const session = await getCurrentSession();
  if (!session) redirect("/login");

  if (!hasPermission(session.role, "pbx:read")) {
    return <PermissionDeniedState role={session.role} requiredScope="pbx:read" />;
  }

  const [routes, catalog, trunks, validation] = await Promise.all([
    prisma.inboundRoute.findMany({
      where: { companyId: session.company.id },
      include: { trunk: { select: { name: true } } },
      orderBy: [{ priority: "asc" }, { name: "asc" }],
    }),
    loadDestinationCatalog(session.company.id),
    prisma.trunk.findMany({
      where: { companyId: session.company.id },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    callAgentConfigValidate(),
  ]);

  return (
    <InboundRoutesView
      initialRoutes={routes.map((r) => ({
        id: r.id,
        name: r.name,
        didPattern: r.didPattern,
        trunkId: r.trunkId,
        trunkName: r.trunk?.name ?? null,
        priority: r.priority,
        destinationType: r.destinationType,
        destinationValue: r.destinationValue,
        fallbackType: r.fallbackType,
        fallbackValue: r.fallbackValue,
        enabled: r.enabled,
        version: r.version,
      }))}
      catalog={catalog}
      trunks={trunks}
      initialValidation={validation.data}
      initialAgentReachable={validation.reachable}
      canWrite={hasPermission(session.role, "pbx:write")}
    />
  );
}

export default function InboundRoutesPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-44" />
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <InboundRoutesContent />
    </Suspense>
  );
}
