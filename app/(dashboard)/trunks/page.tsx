import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { prisma } from "@/server/db";
import { hasPermission } from "@/lib/rbac";
import { callAgentConfigValidate, fetchPbxAgentState } from "@/server/pbx-client";
import { TrunksView } from "@/components/pbx/trunks-view";
import { PermissionDeniedState, Skeleton } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "SIP Trunks",
};

async function TrunksContent() {
  const session = await getCurrentSession();
  if (!session) redirect("/login");

  if (!hasPermission(session.role, "pbx:read")) {
    return <PermissionDeniedState role={session.role} requiredScope="pbx:read" />;
  }

  const [rows, live, validation] = await Promise.all([
    prisma.trunk.findMany({
      where: { companyId: session.company.id },
      include: {
        _count: {
          select: {
            inboundRoutes: true,
            primaryOutboundRoutes: true,
            secondaryOutboundRoutes: true,
          },
        },
      },
      orderBy: { name: "asc" },
    }),
    fetchPbxAgentState(session.company.id, session.role, session.extensionNumber),
    callAgentConfigValidate(),
  ]);

  const liveMap = new Map(live.snapshot.endpoints.map((e) => [e.endpoint, e]));

  return (
    <TrunksView
      initialTrunks={rows.map((t) => ({
        id: t.id,
        name: t.name,
        slug: t.slug,
        providerType: t.providerType,
        host: t.host,
        port: t.port,
        transport: t.transport,
        username: t.username,
        hasSecret: Boolean(t.secretEncrypted),
        secretMasked: t.secretEncrypted ? "••••••••••••" : null,
        fromDomain: t.fromDomain,
        outboundCallerId: t.outboundCallerId,
        callerIdPolicy: t.callerIdPolicy,
        matchIp: t.matchIp,
        maxChannels: t.maxChannels,
        enabled: t.enabled,
        version: t.version,
        inboundRouteCount: t._count.inboundRoutes,
        outboundRouteCount:
          t._count.primaryOutboundRoutes + t._count.secondaryOutboundRoutes,
        liveStatus: liveMap.get(`trunk-${t.slug}`)?.state ?? "unregistered",
      }))}
      initialValidation={validation.data}
      initialAgentReachable={live.reachable && validation.reachable}
      canWrite={hasPermission(session.role, "pbx:write")}
    />
  );
}

export default function TrunksPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-44" />
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <TrunksContent />
    </Suspense>
  );
}
