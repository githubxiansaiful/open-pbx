import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { fetchPbxAgentState } from "@/server/pbx-client";
import { getOverviewCallMetrics } from "@/server/calls";
import { prisma } from "@/server/db";
import { hasPermission, ROLE_DESCRIPTIONS } from "@/lib/rbac";
import { OverviewDashboard } from "@/components/pbx/overview-dashboard";
import { Skeleton } from "@/components/ui/primitives";

async function OverviewContent() {
  const session = await getCurrentSession();
  if (!session) {
    redirect("/login");
  }

  const canReadAudit = hasPermission(session.role, "audit:read");

  const [live, metrics, recentAudit] = await Promise.all([
    fetchPbxAgentState(session.company.id, session.role, session.extensionNumber),
    getOverviewCallMetrics({
      companyId: session.company.id,
      role: session.role,
      extensionNumber: session.extensionNumber,
    }),
    canReadAudit
      ? prisma.auditLog.findMany({
          where: { companyId: session.company.id },
          orderBy: { createdAt: "desc" },
          take: 5,
        })
      : Promise.resolve([]),
  ]);

  return (
    <OverviewDashboard
      companyName={session.company.name}
      displayName={session.user.displayName}
      roleLabel={ROLE_DESCRIPTIONS[session.role].label}
      timezone={session.company.timezone}
      initialLive={{
        streamConnected: false,
        agentReachable: live.reachable,
        amiStatus: live.snapshot.amiStatus,
        stale: live.snapshot.stale,
        lastSyncAt: live.snapshot.lastSnapshotAt ?? new Date().toISOString(),
        lastError: live.snapshot.lastError,
        endpoints: live.snapshot.endpoints,
        liveCalls: live.snapshot.liveCalls,
      }}
      initialMetrics={metrics}
      recentAudit={recentAudit.map((r) => ({
        id: r.id,
        action: r.action,
        actorEmail: r.actorEmail,
        result: r.result,
        createdAt: r.createdAt.toISOString(),
      }))}
      canReadAudit={canReadAudit}
    />
  );
}

export default function OverviewPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-56" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
          </div>
          <Skeleton className="h-72 w-full" />
        </div>
      }
    >
      <OverviewContent />
    </Suspense>
  );
}
