import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { simulateScheduleSchema } from "@/lib/validation";
import { evaluateBusinessSchedule } from "@/lib/schedule-engine";
import { requireApiAuth } from "@/server/auth";

export async function POST(req: NextRequest) {
  const result = await requireApiAuth(req, "pbx:read");
  if (!result.ok) return result.response;

  const { auth, requestId } = result;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("VALIDATION_ERROR", "Invalid JSON payload.", 400, requestId);
  }

  const parsed = simulateScheduleSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(
      "VALIDATION_ERROR",
      "Provide a valid scheduleId and ISO-8601 timestamp with timezone offset.",
      400,
      requestId,
    );
  }

  const schedule = await prisma.businessSchedule.findFirst({
    where: { id: parsed.data.scheduleId, companyId: auth.company.id },
    include: {
      windows: { orderBy: [{ dayOfWeek: "asc" }, { startTime: "asc" }] },
      holidays: { orderBy: { date: "asc" } },
    },
  });
  if (!schedule) {
    return apiError("NOT_FOUND", "Schedule not found.", 404, requestId);
  }

  const evaluation = evaluateBusinessSchedule(schedule, new Date(parsed.data.timestampIso));
  return apiOk(
    {
      scheduleId: schedule.id,
      scheduleName: schedule.name,
      timestampIso: parsed.data.timestampIso,
      ...evaluation,
    },
    requestId,
  );
}
