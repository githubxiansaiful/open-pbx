import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { fetchPbxAgentState } from "@/server/pbx-client";
import { hasAnyPermission } from "@/lib/rbac";
import { LiveCallsView } from "@/components/pbx/live-calls-view";
import { PermissionDeniedState, Skeleton } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "Live Calls",
};

async function LiveCallsContent() {
  const session = await getCurrentSession();
  if (!session) {
    redirect("/login");
  }

  if (!hasAnyPermission(session.role, ["calls:read:all", "calls:read:own"])) {
    return <PermissionDeniedState role={session.role} requiredScope="calls:read" />;
  }

  const live = await fetchPbxAgentState(
    session.company.id,
    session.role,
    session.extensionNumber,
  );

  return (
    <LiveCallsView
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
      timezone={session.company.timezone}
    />
  );
}

export default function LiveCallsPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <LiveCallsContent />
    </Suspense>
  );
}
