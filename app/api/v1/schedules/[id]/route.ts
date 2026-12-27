import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { updateScheduleSchema } from "@/lib/validation";
import { evaluateBusinessSchedule } from "@/lib/schedule-engine";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import { findDestinationDependents, validateProposedRouteGraph } from "@/server/route-graph";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const result = await requireApiAuth(req, "pbx:write");
  if (!result.ok) return result.response;

  const { auth, requestId } = result;
  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin mutation blocked.", 403, requestId);
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return apiError("VALIDATION_ERROR", "Invalid schedule identifier.", 400, requestId);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("VALIDATION_ERROR", "Invalid JSON payload.", 400, requestId);
  }

  const parsed = updateScheduleSchema.safeParse(body);
  if (!parsed.success) {
    return apiError("VALIDATION_ERROR", "Invalid schedule update fields.", 400, requestId, {
      fieldErrors: parsed.error.flatten().fieldErrors,
    });
  }

  const existing = await prisma.businessSchedule.findFirst({
    where: { id, companyId: auth.company.id },
  });
  if (!existing) {
    return apiError("NOT_FOUND", "Schedule not found.", 404, requestId);
  }
  if (existing.version !== parsed.data.version) {
    return apiError("CONFLICT", "Schedule was modified concurrently. Refresh and retry.", 409, requestId);
  }

  const data = parsed.data;
  const nextOpenType = data.openDestType ?? existing.openDestType;
  const nextOpenVal =
    nextOpenType === "HANGUP" ? "hangup" : data.openDestValue ?? existing.openDestValue;
  const nextClosedType = data.closedDestType ?? existing.closedDestType;
  const nextClosedVal =
    nextClosedType === "HANGUP" ? "hangup" : data.closedDestValue ?? existing.closedDestValue;

  const graphCheck = await validateProposedRouteGraph(auth.company.id, (g) => ({
    ...g,
    schedules: g.schedules.map((s) =>
      s.id === id
        ? {
            id,
            name: data.name ?? existing.name,
            slug: existing.slug,
            openDestType: nextOpenType,
            openDestValue: nextOpenVal,
            closedDestType: nextClosedType,
            closedDestValue: nextClosedVal,
            enabled: data.enabled ?? existing.enabled,
          }
        : s,
    ),
  }));
  if (!graphCheck.valid) {
    return apiError("VALIDATION_ERROR", graphCheck.errors[0], 400, requestId, {
      errors: graphCheck.errors,
    });
  }

  const updated = await prisma.$transaction(async (tx) => {
    if (data.windows !== undefined) {
      await tx.scheduleWindow.deleteMany({ where: { scheduleId: id } });
      if (data.windows.length > 0) {
        await tx.scheduleWindow.createMany({
          data: data.windows.map((w) => ({
            scheduleId: id,
            dayOfWeek: w.dayOfWeek,
            startTime: w.startTime,
            endTime: w.endTime,
          })),
        });
      }
    }

    if (data.holidays !== undefined) {
      await tx.scheduleHoliday.deleteMany({ where: { scheduleId: id } });
      const uniqueHolidays = Array.from(new Map(data.holidays.map((h) => [h.date, h])).values());
      if (uniqueHolidays.length > 0) {
        await tx.scheduleHoliday.createMany({
          data: uniqueHolidays.map((h) => ({
            scheduleId: id,
            name: h.name,
            date: h.date,
            allDay: h.allDay,
            startTime: h.allDay ? null : h.startTime ?? null,
            endTime: h.allDay ? null : h.endTime ?? null,
          })),
        });
      }
    }

    return tx.businessSchedule.update({
      where: { id },
      data: {
        name: data.name ?? existing.name,
        timezone: data.timezone ?? existing.timezone,
        openDestType: nextOpenType,
        openDestValue: nextOpenVal,
        closedDestType: nextClosedType,
        closedDestValue: nextClosedVal,
        enabled: data.enabled ?? existing.enabled,
        version: { increment: 1 },
      },
      include: {
        windows: { orderBy: [{ dayOfWeek: "asc" }, { startTime: "asc" }] },
        holidays: { orderBy: { date: "asc" } },
      },
    });
  });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "schedules.update",
    targetType: "BusinessSchedule",
    targetId: updated.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { slug: updated.slug, timezone: updated.timezone, version: updated.version },
  });

  return apiOk(
    {
      id: updated.id,
      name: updated.name,
      slug: updated.slug,
      timezone: updated.timezone,
      openDestType: updated.openDestType,
      openDestValue: updated.openDestValue,
      closedDestType: updated.closedDestType,
      closedDestValue: updated.closedDestValue,
      enabled: updated.enabled,
      version: updated.version,
      windows: updated.windows,
      holidays: updated.holidays,
      currentStatus: evaluateBusinessSchedule(updated, new Date()),
      updatedAt: updated.updatedAt.toISOString(),
    },
    requestId,
  );
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const result = await requireApiAuth(req, "pbx:write");
  if (!result.ok) return result.response;

  const { auth, requestId } = result;
  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin mutation blocked.", 403, requestId);
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return apiError("VALIDATION_ERROR", "Invalid schedule identifier.", 400, requestId);
  }

  const existing = await prisma.businessSchedule.findFirst({
    where: { id, companyId: auth.company.id },
  });
  if (!existing) {
    return apiError("NOT_FOUND", "Schedule not found.", 404, requestId);
  }

  const refs = await findDestinationDependents(auth.company.id, "SCHEDULE", existing.slug);
  if (refs.length > 0) {
    return apiError(
      "CONFLICT",
      `Cannot delete schedule '${existing.name}': still referenced by ${refs.join(", ")}.`,
      409,
      requestId,
    );
  }

  await prisma.businessSchedule.delete({ where: { id } });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "schedules.delete",
    targetType: "BusinessSchedule",
    targetId: existing.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { slug: existing.slug },
  });

  return apiOk({ deleted: true, slug: existing.slug }, requestId);
}
