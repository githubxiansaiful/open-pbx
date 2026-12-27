import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { listCallHistory } from "@/server/calls";
import { hasAnyPermission } from "@/lib/rbac";
import { CallHistoryView } from "@/components/pbx/call-history-view";
import { PermissionDeniedState, Skeleton } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "Call History",
};

async function CallHistoryContent() {
  const session = await getCurrentSession();
  if (!session) {
    redirect("/login");
  }

  if (!hasAnyPermission(session.role, ["calls:read:all", "calls:read:own"])) {
    return <PermissionDeniedState role={session.role} requiredScope="calls:read" />;
  }

  const data = await listCallHistory({
    companyId: session.company.id,
    role: session.role,
    extensionNumber: session.extensionNumber,
    limit: 25,
  });

  return (
    <CallHistoryView
      initialItems={data.items}
      initialNextCursor={data.nextCursor}
      timezone={session.company.timezone}
    />
  );
}

export default function CallHistoryPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-44" />
          <Skeleton className="h-72 w-full" />
        </div>
      }
    >
      <CallHistoryContent />
    </Suspense>
  );
}
