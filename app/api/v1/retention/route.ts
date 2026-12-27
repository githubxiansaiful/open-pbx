import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { retentionJobSchema } from "@/lib/validation";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { runRetentionPolicy } from "@/server/media-sync";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, "retention:read");
  if (!result.ok) return result.response;

  const [company, runs] = await Promise.all([
    prisma.company.findUniqueOrThrow({
      where: { id: result.auth.company.id },
      select: { retentionDays: true, recordingEnabled: true, recordingConsentRequired: true },
    }),
    prisma.retentionJobRun.findMany({
      where: { companyId: result.auth.company.id },
      orderBy: { createdAt: "desc" },
      take: 25,
    }),
  ]);

  return apiOk(
    {
      policy: company,
      runs: runs.map((r) => ({
        id: r.id,
        mode: r.mode,
        retentionDays: r.retentionDays,
        cutoffAt: r.cutoffAt.toISOString(),
        recordingsMatched: r.recordingsMatched,
        recordingsDeleted: r.recordingsDeleted,
        voicemailsMatched: r.voicemailsMatched,
        voicemailsDeleted: r.voicemailsDeleted,
        bytesReclaimed: Number(r.bytesReclaimed),
        actorEmail: r.actorEmail,
        createdAt: r.createdAt.toISOString(),
      })),
    },
    result.requestId,
  );
}

export async function POST(req: NextRequest) {
  const result = await requireApiAuth(req, "retention:write");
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

  const parsed = retentionJobSchema.safeParse(body);
  if (!parsed.success) {
    return apiError("VALIDATION_ERROR", "Provide mode DRY_RUN or EXECUTE.", 400, requestId, {
      fieldErrors: parsed.error.flatten().fieldErrors,
    });
  }

  const run = await runRetentionPolicy({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    mode: parsed.data.mode,
    retentionDaysOverride: parsed.data.retentionDays,
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
  });

  return apiOk(run, requestId, 200);
}
