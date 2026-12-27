import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { createQueueSchema } from "@/lib/validation";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import { validateProposedRouteGraph } from "@/server/route-graph";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, "pbx:read");
  if (!result.ok) return result.response;

  const queues = await prisma.queue.findMany({
    where: { companyId: result.auth.company.id },
    include: { members: { orderBy: [{ penalty: "asc" }, { extensionNumber: "asc" }] } },
    orderBy: { name: "asc" },
  });

  return apiOk(
    {
      queues: queues.map((q) => ({
        id: q.id,
        name: q.name,
        slug: q.slug,
        strategy: q.strategy,
        timeoutSeconds: q.timeoutSeconds,
        maxWaitSeconds: q.maxWaitSeconds,
        maxCallers: q.maxCallers,
        wrapupTimeSeconds: q.wrapupTimeSeconds,
        joinEmpty: q.joinEmpty,
        members: q.members.map((m) => ({
          id: m.id,
          extensionNumber: m.extensionNumber,
          penalty: m.penalty,
          paused: m.paused,
        })),
        overflowType: q.overflowType,
        overflowValue: q.overflowValue,
        enabled: q.enabled,
        version: q.version,
        updatedAt: q.updatedAt.toISOString(),
      })),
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

  const parsed = createQueueSchema.safeParse(body);
  if (!parsed.success) {
    return apiError("VALIDATION_ERROR", "Invalid queue fields.", 400, requestId, {
      fieldErrors: parsed.error.flatten().fieldErrors,
    });
  }

  const data = parsed.data;
  const dedupMap = new Map<string, { extensionNumber: string; penalty: number; paused: boolean }>();
  for (const m of data.members) {
    dedupMap.set(m.extensionNumber, m);
  }
  const members = Array.from(dedupMap.values());

  const existingSlug = await prisma.queue.findFirst({
    where: { companyId: auth.company.id, slug: data.slug },
    select: { id: true },
  });
  if (existingSlug) {
    return apiError("CONFLICT", `Queue slug '${data.slug}' already exists.`, 409, requestId);
  }

  const overflowValue = data.overflowType === "HANGUP" ? null : data.overflowValue ?? null;

  const graphCheck = await validateProposedRouteGraph(auth.company.id, (g) => ({
    ...g,
    queues: [
      ...g.queues,
      {
        id: "proposed",
        name: data.name,
        slug: data.slug,
        members: members.map((m) => m.extensionNumber),
        overflowType: data.overflowType,
        overflowValue,
        enabled: data.enabled,
      },
    ],
  }));
  if (!graphCheck.valid) {
    return apiError("VALIDATION_ERROR", graphCheck.errors[0], 400, requestId, {
      errors: graphCheck.errors,
    });
  }

  const created = await prisma.queue.create({
    data: {
      companyId: auth.company.id,
      instanceId: (process.env.PBX_INSTANCE_ID ?? "gta-pbx-lab").trim(),
      name: data.name,
      slug: data.slug,
      strategy: data.strategy,
      timeoutSeconds: data.timeoutSeconds,
      maxWaitSeconds: data.maxWaitSeconds,
      maxCallers: data.maxCallers,
      wrapupTimeSeconds: data.wrapupTimeSeconds,
      joinEmpty: data.joinEmpty,
      overflowType: data.overflowType,
      overflowValue,
      enabled: data.enabled,
      members: {
        create: members.map((m) => ({
          extensionNumber: m.extensionNumber,
          penalty: m.penalty,
          paused: m.paused,
        })),
      },
    },
    include: { members: { orderBy: [{ penalty: "asc" }, { extensionNumber: "asc" }] } },
  });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "queues.create",
    targetType: "Queue",
    targetId: created.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { slug: created.slug, strategy: created.strategy, agentCount: members.length },
  });

  return apiOk(
    {
      id: created.id,
      name: created.name,
      slug: created.slug,
      strategy: created.strategy,
      timeoutSeconds: created.timeoutSeconds,
      maxWaitSeconds: created.maxWaitSeconds,
      maxCallers: created.maxCallers,
      wrapupTimeSeconds: created.wrapupTimeSeconds,
      joinEmpty: created.joinEmpty,
      members: created.members,
      overflowType: created.overflowType,
      overflowValue: created.overflowValue,
      enabled: created.enabled,
      version: created.version,
      updatedAt: created.updatedAt.toISOString(),
    },
    requestId,
    201,
  );
}
