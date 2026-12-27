import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiOk } from "@/lib/api-response";
import { requireApiAuth } from "@/server/auth";
import { callAgentConfigValidate } from "@/server/pbx-client";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, "pbx:read");
  if (!result.ok) {
    return result.response;
  }

  const { auth, requestId } = result;
  const [revisions, jobs, validation] = await Promise.all([
    prisma.configRevision.findMany({
      where: { companyId: auth.company.id },
      orderBy: { revisionNumber: "desc" },
      take: 15,
    }),
    prisma.configApplyJob.findMany({
      where: { companyId: auth.company.id },
      include: {
        revision: { select: { revisionNumber: true, configHash: true } },
      },
      orderBy: { startedAt: "desc" },
      take: 15,
    }),
    callAgentConfigValidate(),
  ]);

  return apiOk(
    {
      agentReachable: validation.reachable,
      validation: validation.data,
      revisions: revisions.map((r) => ({
        id: r.id,
        revisionNumber: r.revisionNumber,
        configHash: r.configHash,
        status: r.status,
        createdByEmail: r.createdByEmail,
        appliedAt: r.appliedAt?.toISOString() ?? null,
        createdAt: r.createdAt.toISOString(),
        extensionCount: Array.isArray(r.snapshotJson) ? r.snapshotJson.length : 0,
      })),
      jobs: jobs.map((j) => ({
        id: j.id,
        operation: j.operation,
        status: j.status,
        revisionNumber: j.revision.revisionNumber,
        actorEmail: j.actorEmail,
        correlationId: j.correlationId,
        activeCallsDuringReload: j.activeCallsDuringReload,
        reloadedModules: j.reloadedModules,
        verifiedEndpoints: j.verifiedEndpoints,
        failureReason: j.failureReason,
        startedAt: j.startedAt.toISOString(),
        finishedAt: j.finishedAt?.toISOString() ?? null,
      })),
    },
    requestId,
  );
}
