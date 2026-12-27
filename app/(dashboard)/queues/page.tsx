import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { prisma } from "@/server/db";
import { hasPermission } from "@/lib/rbac";
import { callAgentConfigValidate } from "@/server/pbx-client";
import { loadDestinationCatalog } from "@/server/flow-options";
import { QueuesView } from "@/components/pbx/queues-view";
import { PermissionDeniedState, Skeleton } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "Call Queues",
};

async function QueuesContent() {
  const session = await getCurrentSession();
  if (!session) redirect("/login");
  if (!hasPermission(session.role, "pbx:read")) {
    return <PermissionDeniedState role={session.role} requiredScope="pbx:read" />;
  }

  const [queues, catalog, validation] = await Promise.all([
    prisma.queue.findMany({
      where: { companyId: session.company.id },
      include: { members: { orderBy: [{ penalty: "asc" }, { extensionNumber: "asc" }] } },
      orderBy: { name: "asc" },
    }),
    loadDestinationCatalog(session.company.id),
    callAgentConfigValidate(),
  ]);

  return (
    <QueuesView
      initialQueues={queues.map((q) => ({
        id: q.id,
        name: q.name,
        slug: q.slug,
        strategy: q.strategy,
        timeoutSeconds: q.timeoutSeconds,
        maxWaitSeconds: q.maxWaitSeconds,
        maxCallers: q.maxCallers,
        wrapupTimeSeconds: q.wrapupTimeSeconds,
        joinEmpty: q.joinEmpty,
        members: q.members.map((m) => ({
          extensionNumber: m.extensionNumber,
          penalty: m.penalty,
          paused: m.paused,
        })),
        overflowType: q.overflowType,
        overflowValue: q.overflowValue,
        enabled: q.enabled,
        version: q.version,
      }))}
      catalog={catalog}
      initialValidation={validation.data}
      initialAgentReachable={validation.reachable}
      canWrite={hasPermission(session.role, "pbx:write")}
    />
  );
}

export default function QueuesPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-52" />
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <QueuesContent />
    </Suspense>
  );
}
