import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { prisma } from "@/server/db";
import { hasPermission } from "@/lib/rbac";
import { buildCallReport } from "@/lib/reporting-engine";
import { ReportsView } from "@/components/pbx/reports-view";
import { PermissionDeniedState, Skeleton } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "Call Reports",
};

async function fetchInitialReportSummary(
  companyId: string,
  timezone: string,
  canReadAll: boolean,
  extensionNumber: string | null,
) {
  if (!canReadAll && !extensionNumber) {
    return buildCallReport([], timezone);
  }
  const from = new Date(Date.now() - 30 * 86_400_000);
  const sessions = await prisma.callSession.findMany({
    where: {
      companyId,
      startedAt: { gte: from },
      ...(!canReadAll && extensionNumber
        ? {
            OR: [
              { callerNumber: extensionNumber },
              { calleeNumber: extensionNumber },
            ],
          }
        : {}),
    },
    orderBy: { startedAt: "desc" },
    take: 5000,
  });
  return buildCallReport(sessions, timezone);
}

async function ReportsContent() {
  const session = await getCurrentSession();
  if (!session) redirect("/login");

  if (!hasPermission(session.role, "reports:read")) {
    return <PermissionDeniedState role={session.role} requiredScope="reports:read" />;
  }

  const canReadAll = hasPermission(session.role, "calls:read:all");
  const summary = await fetchInitialReportSummary(
    session.company.id,
    session.company.timezone,
    canReadAll,
    session.extensionNumber,
  );

  return (
    <ReportsView
      initialSummary={summary}
      timezone={session.company.timezone}
      canReadAll={canReadAll}
    />
  );
}

export default function ReportsPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-72 w-full" />
        </div>
      }
    >
      <ReportsContent />
    </Suspense>
  );
}
