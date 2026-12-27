import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { createRingGroupSchema } from "@/lib/validation";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import { validateProposedRouteGraph } from "@/server/route-graph";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, "pbx:read");
  if (!result.ok) return result.response;

  const groups = await prisma.ringGroup.findMany({
    where: { companyId: result.auth.company.id },
    include: { members: { orderBy: { position: "asc" } } },
    orderBy: { name: "asc" },
  });

  return apiOk(
    {
      ringGroups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        slug: g.slug,
        strategy: g.strategy,
        ringTimeoutSeconds: g.ringTimeoutSeconds,
        members: g.members.map((m) => m.extensionNumber),
        fallbackType: g.fallbackType,
        fallbackValue: g.fallbackValue,
        enabled: g.enabled,
        version: g.version,
        updatedAt: g.updatedAt.toISOString(),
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

  const parsed = createRingGroupSchema.safeParse(body);
  if (!parsed.success) {
    return apiError("VALIDATION_ERROR", "Invalid ring group fields.", 400, requestId, {
      fieldErrors: parsed.error.flatten().fieldErrors,
    });
  }

  const data = parsed.data;
  const uniqueMembers = Array.from(new Set(data.members));

  const existingSlug = await prisma.ringGroup.findFirst({
    where: { companyId: auth.company.id, slug: data.slug },
    select: { id: true },
  });
  if (existingSlug) {
    return apiError("CONFLICT", `Ring group slug '${data.slug}' already exists.`, 409, requestId);
  }

  const fallbackValue = data.fallbackType === "HANGUP" ? null : data.fallbackValue ?? null;

  const graphCheck = await validateProposedRouteGraph(auth.company.id, (g) => ({
    ...g,
    ringGroups: [
      ...g.ringGroups,
      {
        id: "proposed",
        name: data.name,
        slug: data.slug,
        members: uniqueMembers,
        fallbackType: data.fallbackType,
        fallbackValue,
        enabled: data.enabled,
      },
    ],
  }));

  if (!graphCheck.valid) {
    return apiError("VALIDATION_ERROR", graphCheck.errors[0], 400, requestId, {
      errors: graphCheck.errors,
    });
  }

  const created = await prisma.ringGroup.create({
    data: {
      companyId: auth.company.id,
      instanceId: (process.env.PBX_INSTANCE_ID ?? "gta-pbx-lab").trim(),
      name: data.name,
      slug: data.slug,
      strategy: data.strategy,
      ringTimeoutSeconds: data.ringTimeoutSeconds,
      fallbackType: data.fallbackType,
      fallbackValue,
      enabled: data.enabled,
      members: {
        create: uniqueMembers.map((extensionNumber, idx) => ({
          extensionNumber,
          position: idx,
        })),
      },
    },
    include: { members: { orderBy: { position: "asc" } } },
  });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "ring_groups.create",
    targetType: "RingGroup",
    targetId: created.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: { slug: created.slug, strategy: created.strategy, members: uniqueMembers },
  });

  return apiOk(
    {
      id: created.id,
      name: created.name,
      slug: created.slug,
      strategy: created.strategy,
      ringTimeoutSeconds: created.ringTimeoutSeconds,
      members: created.members.map((m) => m.extensionNumber),
      fallbackType: created.fallbackType,
      fallbackValue: created.fallbackValue,
      enabled: created.enabled,
      version: created.version,
      updatedAt: created.updatedAt.toISOString(),
    },
    requestId,
    201,
  );
}
