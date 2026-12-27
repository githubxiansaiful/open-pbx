import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { prisma } from "@/server/db";
import { hasPermission } from "@/lib/rbac";
import { SoftphoneView } from "@/components/pbx/softphone-view";
import { PermissionDeniedState, Skeleton } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "Browser Softphone",
};

async function SoftphoneContent() {
  const session = await getCurrentSession();
  if (!session) redirect("/login");

  if (!hasPermission(session.role, "softphone:use")) {
    return <PermissionDeniedState role={session.role} requiredScope="softphone:use" />;
  }

  const canSwitch = session.role === "ADMIN" || session.role === "MANAGER";
  const extensions = canSwitch
    ? await prisma.extension.findMany({
        where: {
          companyId: session.company.id,
          enabled: true,
          webrtcEnabled: true,
        },
        select: { number: true, displayName: true },
        orderBy: { number: "asc" },
      })
    : session.extensionNumber
      ? await prisma.extension.findMany({
          where: {
            companyId: session.company.id,
            number: session.extensionNumber,
            enabled: true,
            webrtcEnabled: true,
          },
          select: { number: true, displayName: true },
        })
      : [];

  return (
    <SoftphoneView
      availableExtensions={extensions}
      defaultExtension={session.extensionNumber ?? extensions[0]?.number ?? null}
      canSwitchExtension={canSwitch}
    />
  );
}

export default function SoftphonePage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-96 w-full" />
        </div>
      }
    >
      <SoftphoneContent />
    </Suspense>
  );
}
