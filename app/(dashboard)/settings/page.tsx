import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { prisma } from "@/server/db";
import { hasPermission } from "@/lib/rbac";
import { SettingsView } from "@/components/settings/settings-view";
import { PermissionDeniedState, Skeleton } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "Settings",
};

async function SettingsContent() {
  const session = await getCurrentSession();
  if (!session) {
    redirect("/login");
  }

  if (!hasPermission(session.role, "settings:read")) {
    return <PermissionDeniedState role={session.role} requiredScope="settings:read" />;
  }

  const company = await prisma.company.findUniqueOrThrow({
    where: { id: session.company.id },
  });

  return (
    <SettingsView
      initialSettings={{
        id: company.id,
        slug: company.slug,
        name: company.name,
        timezone: company.timezone,
        recordingEnabled: company.recordingEnabled,
        recordingConsentRequired: company.recordingConsentRequired,
        retentionDays: company.retentionDays,
        sessionTtlHours: company.sessionTtlHours,
        version: company.version,
        updatedAt: company.updatedAt.toISOString(),
      }}
      canEdit={hasPermission(session.role, "settings:write")}
      role={session.role}
    />
  );
}

export default function SettingsPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-36" />
          <Skeleton className="h-72 w-full" />
        </div>
      }
    >
      <SettingsContent />
    </Suspense>
  );
}
