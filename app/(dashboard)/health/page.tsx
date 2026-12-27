import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { collectSystemHealth } from "@/server/health";
import { hasPermission } from "@/lib/rbac";
import { HealthView } from "@/components/health/health-view";
import { Skeleton } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "System Health",
};

async function HealthContent() {
  const session = await getCurrentSession();
  if (!session) {
    redirect("/login");
  }

  const includeDetails = hasPermission(session.role, "health:read");
  const report = await collectSystemHealth({
    companyId: session.company.id,
    timezone: session.company.timezone,
    includeDetails,
  });

  return <HealthView initialReport={report} canRecordSnapshot={includeDetails} />;
}

export default function HealthPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-44" />
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <HealthContent />
    </Suspense>
  );
}
