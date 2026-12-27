import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { prisma } from "@/server/db";
import { hasPermission } from "@/lib/rbac";
import { AuditView } from "@/components/audit/audit-view";
import { PermissionDeniedState, Skeleton } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "Audit Log",
};

async function AuditContent() {
  const session = await getCurrentSession();
  if (!session) {
    redirect("/login");
  }

  if (!hasPermission(session.role, "audit:read")) {
    return <PermissionDeniedState role={session.role} requiredScope="audit:read" />;
  }

  const limit = 25;
  const rows = await prisma.auditLog.findMany({
    where: { companyId: session.company.id },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const pageItems = hasMore ? rows.slice(0, limit) : rows;

  return (
    <AuditView
      initialItems={pageItems.map((entry) => ({
        id: entry.id,
        actorEmail: entry.actorEmail,
        action: entry.action,
        targetType: entry.targetType,
        targetId: entry.targetId,
        result: entry.result,
        correlationId: entry.correlationId,
        ipAddress: entry.ipAddress,
        metadata: entry.metadata,
        createdAt: entry.createdAt.toISOString(),
      }))}
      initialNextCursor={hasMore ? pageItems[pageItems.length - 1]?.id ?? null : null}
      timezone={session.company.timezone}
    />
  );
}

export default function AuditPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-36" />
          <Skeleton className="h-72 w-full" />
        </div>
      }
    >
      <AuditContent />
    </Suspense>
  );
}
