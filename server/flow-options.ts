import "server-only";
import { prisma } from "@/server/db";
import type { DestinationCatalog } from "@/components/pbx/destination-picker";

export async function loadDestinationCatalog(companyId: string): Promise<DestinationCatalog> {
  const [extensions, ivrs, ringGroups, queues, schedules] = await Promise.all([
    prisma.extension.findMany({
      where: { companyId },
      select: { number: true, displayName: true },
      orderBy: { number: "asc" },
    }),
    prisma.ivrMenu.findMany({
      where: { companyId },
      select: { slug: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.ringGroup.findMany({
      where: { companyId },
      select: { slug: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.queue.findMany({
      where: { companyId },
      select: { slug: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.businessSchedule.findMany({
      where: { companyId },
      select: { slug: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);

  return { extensions, ivrs, ringGroups, queues, schedules };
}
