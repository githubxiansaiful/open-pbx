import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { prisma } from "@/server/db";
import { hasPermission } from "@/lib/rbac";
import { callAgentConfigValidate } from "@/server/pbx-client";
import { OutboundRoutesView } from "@/components/pbx/outbound-routes-view";
import { PermissionDeniedState, Skeleton } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "Outbound Routes",
};

async function OutboundRoutesContent() {
  const session = await getCurrentSession();
  if (!session) redirect("/login");

  if (!hasPermission(session.role, "pbx:read")) {
    return <PermissionDeniedState role={session.role} requiredScope="pbx:read" />;
  }

  const [routes, trunks, extensions, validation] = await Promise.all([
    prisma.outboundRoute.findMany({
      where: { companyId: session.company.id },
      include: {
        primaryTrunk: { select: { name: true, slug: true } },
        secondaryTrunk: { select: { name: true } },
      },
      orderBy: [{ priority: "asc" }, { name: "asc" }],
    }),
    prisma.trunk.findMany({
      where: { companyId: session.company.id },
      select: { id: true, name: true, slug: true },
      orderBy: { name: "asc" },
    }),
    prisma.extension.findMany({
      where: { companyId: session.company.id },
      select: { number: true, displayName: true, outboundPermission: true },
      orderBy: { number: "asc" },
    }),
    callAgentConfigValidate(),
  ]);

  return (
    <OutboundRoutesView
      initialRoutes={routes.map((r) => ({
        id: r.id,
        name: r.name,
        priority: r.priority,
        pattern: r.pattern,
        stripDigits: r.stripDigits,
        prependDigits: r.prependDigits,
        requiredPermission: r.requiredPermission,
        callerIdOverride: r.callerIdOverride,
        primaryTrunkId: r.primaryTrunkId,
        primaryTrunkName: r.primaryTrunk.name,
        primaryTrunkSlug: r.primaryTrunk.slug,
        secondaryTrunkId: r.secondaryTrunkId,
        secondaryTrunkName: r.secondaryTrunk?.name ?? null,
        enabled: r.enabled,
        version: r.version,
      }))}
      trunks={trunks}
      extensions={extensions}
      initialValidation={validation.data}
      initialAgentReachable={validation.reachable}
      canWrite={hasPermission(session.role, "pbx:write")}
    />
  );
}

export default function OutboundRoutesPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-44" />
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <OutboundRoutesContent />
    </Suspense>
  );
}
