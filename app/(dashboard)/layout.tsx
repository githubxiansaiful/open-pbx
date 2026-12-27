import { Suspense, type ReactNode } from "react";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { collectSystemHealth } from "@/server/health";
import { AppShell } from "@/components/shell/app-shell";
import { Skeleton } from "@/components/ui/primitives";

async function AuthenticatedShell({ children }: { children: ReactNode }) {
  const session = await getCurrentSession();
  if (!session) {
    redirect("/login");
  }

  const health = await collectSystemHealth({
    companyId: session.company.id,
    timezone: session.company.timezone,
    includeDetails: false,
  });

  return (
    <AppShell
      user={{
        id: session.user.id,
        email: session.user.email,
        displayName: session.user.displayName,
        role: session.role,
        extensionNumber: session.extensionNumber,
        companyName: session.company.name,
        timezone: session.company.timezone,
      }}
      healthStatus={health.overallStatus}
    >
      {children}
    </AppShell>
  );
}

function ShellFallback() {
  return (
    <div className="flex min-h-screen bg-canvas">
      <div className="hidden w-[248px] border-r border-border bg-card p-4 lg:block">
        <Skeleton className="h-8 w-36" />
        <div className="mt-6 space-y-2">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      </div>
      <div className="flex flex-1 flex-col">
        <div className="h-14 border-b border-border bg-card px-5" />
        <div className="space-y-4 p-6">
          <Skeleton className="h-7 w-48" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-28 w-full" />
          </div>
        </div>
      </div>
    </div>
  );
}

export default function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<ShellFallback />}>
      <AuthenticatedShell>{children}</AuthenticatedShell>
    </Suspense>
  );
}
