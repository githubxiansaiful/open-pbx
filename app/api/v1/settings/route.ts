import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { updateSettingsSchema } from "@/lib/validation";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, "settings:read");
  if (!result.ok) {
    return result.response;
  }

  const company = await prisma.company.findUnique({
    where: { id: result.auth.company.id },
  });

  if (!company) {
    return apiError("NOT_FOUND", "Company settings not found.", 404, result.requestId);
  }

  return apiOk(
    {
      id: company.id,
      slug: company.slug,
      name: company.name,
      timezone: company.timezone,
      recordingEnabled: company.recordingEnabled,
      recordingConsentRequired: company.recordingConsentRequired,
      recordingAnnouncementPrompt: company.recordingAnnouncementPrompt,
      retentionDays: company.retentionDays,
      sessionTtlHours: company.sessionTtlHours,
      version: company.version,
      updatedAt: company.updatedAt.toISOString(),
    },
    result.requestId,
  );
}

export async function PATCH(req: NextRequest) {
  const result = await requireApiAuth(req, "settings:write");
  if (!result.ok) {
    return result.response;
  }

  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin mutation blocked.", 403, result.requestId);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("VALIDATION_ERROR", "Invalid JSON payload.", 400, result.requestId);
  }

  const parsed = updateSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(
      "VALIDATION_ERROR",
      "One or more settings values are invalid.",
      400,
      result.requestId,
      { fieldErrors: parsed.error.flatten().fieldErrors },
    );
  }

  const { version, ...updates } = parsed.data;

  // Optimistic concurrency update
  const updatedCount = await prisma.company.updateMany({
    where: {
      id: result.auth.company.id,
      version,
    },
    data: {
      ...updates,
      version: { increment: 1 },
    },
  });

  if (updatedCount.count === 0) {
    return apiError(
      "CONFLICT",
      "Settings were modified by another administrator. Reload and try again.",
      409,
      result.requestId,
    );
  }

  const fresh = await prisma.company.findUniqueOrThrow({
    where: { id: result.auth.company.id },
  });

  await writeAuditLog({
    companyId: result.auth.company.id,
    actorUserId: result.auth.user.id,
    actorEmail: result.auth.user.email,
    action: "settings.update",
    targetType: "Company",
    targetId: fresh.id,
    result: "SUCCESS",
    correlationId: result.requestId,
    ipAddress: getClientIp(req.headers),
    metadata: {
      timezone: fresh.timezone,
      recordingEnabled: fresh.recordingEnabled,
      recordingConsentRequired: fresh.recordingConsentRequired,
      recordingAnnouncementPrompt: fresh.recordingAnnouncementPrompt,
      retentionDays: fresh.retentionDays,
      sessionTtlHours: fresh.sessionTtlHours,
      version: fresh.version,
    },
  });

  return apiOk(
    {
      id: fresh.id,
      slug: fresh.slug,
      name: fresh.name,
      timezone: fresh.timezone,
      recordingEnabled: fresh.recordingEnabled,
      recordingConsentRequired: fresh.recordingConsentRequired,
      recordingAnnouncementPrompt: fresh.recordingAnnouncementPrompt,
      retentionDays: fresh.retentionDays,
      sessionTtlHours: fresh.sessionTtlHours,
      version: fresh.version,
      updatedAt: fresh.updatedAt.toISOString(),
    },
    result.requestId,
  );
}
