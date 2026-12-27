import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { prisma } from "@/server/db";
import { hasPermission } from "@/lib/rbac";
import { evaluateBusinessSchedule } from "@/lib/schedule-engine";
import { callAgentConfigValidate } from "@/server/pbx-client";
import { loadDestinationCatalog } from "@/server/flow-options";
import { SchedulesView } from "@/components/pbx/schedules-view";
import { PermissionDeniedState, Skeleton } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "Schedules & Holidays",
};

async function SchedulesContent() {
  const session = await getCurrentSession();
  if (!session) redirect("/login");
  if (!hasPermission(session.role, "pbx:read")) {
    return <PermissionDeniedState role={session.role} requiredScope="pbx:read" />;
  }

  const now = new Date();
  const [schedules, catalog, validation] = await Promise.all([
    prisma.businessSchedule.findMany({
      where: { companyId: session.company.id },
      include: {
        windows: { orderBy: [{ dayOfWeek: "asc" }, { startTime: "asc" }] },
        holidays: { orderBy: { date: "asc" } },
      },
      orderBy: { name: "asc" },
    }),
    loadDestinationCatalog(session.company.id),
    callAgentConfigValidate(),
  ]);

  return (
    <SchedulesView
      initialSchedules={schedules.map((s) => ({
        id: s.id,
        name: s.name,
        slug: s.slug,
        timezone: s.timezone,
        openDestType: s.openDestType,
        openDestValue: s.openDestValue,
        closedDestType: s.closedDestType,
        closedDestValue: s.closedDestValue,
        enabled: s.enabled,
        version: s.version,
        windows: s.windows.map((w) => ({
          dayOfWeek: w.dayOfWeek,
          startTime: w.startTime,
          endTime: w.endTime,
        })),
        holidays: s.holidays.map((h) => ({
          name: h.name,
          date: h.date,
          allDay: h.allDay,
          startTime: h.startTime,
          endTime: h.endTime,
        })),
        currentStatus: evaluateBusinessSchedule(s, now),
      }))}
      defaultTimezone={session.company.timezone}
      catalog={catalog}
      initialValidation={validation.data}
      initialAgentReachable={validation.reachable}
      canWrite={hasPermission(session.role, "pbx:write")}
    />
  );
}

export default function SchedulesPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-52" />
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <SchedulesContent />
    </Suspense>
  );
}
