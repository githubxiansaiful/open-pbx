import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { createScheduleSchema } from "@/lib/validation";
import { evaluateBusinessSchedule } from "@/lib/schedule-engine";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import { validateProposedRouteGraph } from "@/server/route-graph";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, "pbx:read");
  if (!result.ok) return result.response;

  const now = new Date();
  const rows = await prisma.businessSchedule.findMany({
    where: { companyId: result.auth.company.id },
    include: {
      windows: { orderBy: [{ dayOfWeek: "asc" }, { startTime: "asc" }] },
      holidays: { orderBy: { date: "asc" } },
    },
    orderBy: { name: "asc" },
  });

  return apiOk(
    {
      schedules: rows.map((s) => {
        const currentEval = evaluateBusinessSchedule(s, now);
        return {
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
            id: w.id,
            dayOfWeek: w.dayOfWeek,
            startTime: w.startTime,
            endTime: w.endTime,
          })),
          holidays: s.holidays.map((h) => ({
            id: h.id,
            name: h.name,
            date: h.date,
            allDay: h.allDay,
            startTime: h.startTime,
            endTime: h.endTime,
          })),
          currentStatus: currentEval,
          updatedAt: s.updatedAt.toISOString(),
        };
      }),
    },
    result.requestId,
  );
}

export async function POST(req: NextRequest) {
  const result = await requireApiAuth(req, "pbx:write");
  if (!result.ok) return result.response;

  const { auth, requestId } = result;
  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin mutation blocked.", 403, requestId);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("VALIDATION_ERROR", "Invalid JSON payload.", 400, requestId);
  }

  const parsed = createScheduleSchema.safeParse(body);
  if (!parsed.success) {
    return apiError("VALIDATION_ERROR", "Invalid schedule fields.", 400, requestId, {
      fieldErrors: parsed.error.flatten().fieldErrors,
    });
  }

  const data = parsed.data;
  const existingSlug = await prisma.businessSchedule.findFirst({
    where: { companyId: auth.company.id, slug: data.slug },
    select: { id: true },
  });
  if (existingSlug) {
    return apiError("CONFLICT", `Schedule slug '${data.slug}' already exists.`, 409, requestId);
  }

  const openDestValue = data.openDestType === "HANGUP" ? "hangup" : data.openDestValue;
  const closedDestValue = data.closedDestType === "HANGUP" ? "hangup" : data.closedDestValue;

  const graphCheck = await validateProposedRouteGraph(auth.company.id, (g) => ({
    ...g,
    schedules: [
      ...g.schedules,
      {
        id: "proposed",
        name: data.name,
        slug: data.slug,
        openDestType: data.openDestType,
        openDestValue,
        closedDestType: data.closedDestType,
        closedDestValue,
        enabled: data.enabled,
      },
    ],
  }));
  if (!graphCheck.valid) {
    return apiError("VALIDATION_ERROR", graphCheck.errors[0], 400, requestId, {
      errors: graphCheck.errors,
    });
  }

  // Deduplicate holidays by date
  const holidaysMap = new Map(data.holidays.map((h) => [h.date, h]));
  const holidays = Array.from(holidaysMap.values());

  const created = await prisma.businessSchedule.create({
    data: {
      companyId: auth.company.id,
      instanceId: (process.env.PBX_INSTANCE_ID ?? "gta-pbx-lab").trim(),
      name: data.name,
      slug: data.slug,
      timezone: data.timezone,
      openDestType: data.openDestType,
      openDestValue,
      closedDestType: data.closedDestType,
      closedDestValue,
      enabled: data.enabled,
      windows: {
        create: data.windows.map((w) => ({
          dayOfWeek: w.dayOfWeek,
          startTime: w.startTime,
          endTime: w.endTime,
        })),
      },
      holidays: {
        create: holidays.map((h) => ({
          name: h.name,
          date: h.date,
          allDay: h.allDay,
          startTime: h.allDay ? null : h.startTime ?? null,
          endTime: h.allDay ? null : h.endTime ?? null,
        })),
      },
    },
    include: {
      windows: { orderBy: [{ dayOfWeek: "asc" }, { startTime: "asc" }] },
      holidays: { orderBy: { date: "asc" } },
    },
  });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "schedules.create",
    targetType: "BusinessSchedule",
    targetId: created.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: {
      slug: created.slug,
      timezone: created.timezone,
      windowCount: created.windows.length,
      holidayCount: created.holidays.length,
    },
  });

  return apiOk(
    {
      id: created.id,
      name: created.name,
      slug: created.slug,
      timezone: created.timezone,
      openDestType: created.openDestType,
      openDestValue: created.openDestValue,
      closedDestType: created.closedDestType,
      closedDestValue: created.closedDestValue,
      enabled: created.enabled,
      version: created.version,
      windows: created.windows,
      holidays: created.holidays,
      currentStatus: evaluateBusinessSchedule(created, new Date()),
      updatedAt: created.updatedAt.toISOString(),
    },
    requestId,
    201,
  );
}
