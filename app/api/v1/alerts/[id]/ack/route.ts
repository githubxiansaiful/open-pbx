import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const result = await requireApiAuth(req, "ops:write");
  if (!result.ok) return result.response;

  const { auth, requestId } = result;
  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin mutation blocked.", 403, requestId);
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return apiError("VALIDATION_ERROR", "Invalid alert identifier.", 400, requestId);
  }

  const existing = await prisma.systemAlert.findFirst({
    where: { id, companyId: auth.company.id },
  });
  if (!existing) {
    return apiError("NOT_FOUND", "Alert not found.", 404, requestId);
  }

  const updated = await prisma.systemAlert.update({
    where: { id },
    data: {
      acknowledgedAt: new Date(),
      acknowledgedBy: auth.user.email,
    },
  });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "ops.alert.ack",
    targetType: "SystemAlert",
    targetId: updated.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { code: updated.code, severity: updated.severity },
  });

  return apiOk(
    {
      id: updated.id,
      acknowledgedAt: updated.acknowledgedAt?.toISOString() ?? null,
      acknowledgedBy: updated.acknowledgedBy,
    },
    requestId,
  );
}
