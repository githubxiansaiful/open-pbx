import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { hasPermission } from "@/lib/rbac";
import { syncAndLoadOperationsSnapshot } from "@/server/operations";
import { OperationsView } from "@/components/pbx/operations-view";
import { PermissionDeniedState, Skeleton } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "Operations & Hardening",
};

async function OperationsContent() {
  const session = await getCurrentSession();
  if (!session) redirect("/login");

  if (!hasPermission(session.role, "ops:read")) {
    return <PermissionDeniedState role={session.role} requiredScope="ops:read" />;
  }

  const snapshot = await syncAndLoadOperationsSnapshot(session.company.id);

  return (
    <OperationsView
      initialData={snapshot}
      canWrite={hasPermission(session.role, "ops:write")}
    />
  );
}

export default function OperationsPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-72 w-full" />
        </div>
      }
    >
      <OperationsContent />
    </Suspense>
  );
}
