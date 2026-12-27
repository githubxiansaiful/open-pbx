import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { createInboundRouteSchema } from "@/lib/validation";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import { validateProposedRouteGraph } from "@/server/route-graph";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, "pbx:read");
  if (!result.ok) return result.response;

  const rows = await prisma.inboundRoute.findMany({
    where: { companyId: result.auth.company.id },
    include: {
      trunk: { select: { id: true, name: true, slug: true } },
    },
    orderBy: [{ priority: "asc" }, { name: "asc" }],
  });

  return apiOk(
    {
      routes: rows.map((r) => ({
        id: r.id,
        name: r.name,
        didPattern: r.didPattern,
        trunkId: r.trunkId,
        trunkName: r.trunk?.name ?? null,
        priority: r.priority,
        destinationType: r.destinationType,
        destinationValue: r.destinationValue,
        fallbackType: r.fallbackType,
        fallbackValue: r.fallbackValue,
        enabled: r.enabled,
        version: r.version,
        updatedAt: r.updatedAt.toISOString(),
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

  const parsed = createInboundRouteSchema.safeParse(body);
  if (!parsed.success) {
    return apiError("VALIDATION_ERROR", "Invalid inbound route fields.", 400, requestId, {
      fieldErrors: parsed.error.flatten().fieldErrors,
    });
  }

  const data = parsed.data;
  if (data.trunkId) {
    const trunk = await prisma.trunk.findFirst({
      where: { id: data.trunkId, companyId: auth.company.id },
      select: { id: true },
    });
    if (!trunk) {
      return apiError("VALIDATION_ERROR", "Referenced trunk not found.", 400, requestId);
    }
  }

  const destVal = data.destinationType === "HANGUP" ? "hangup" : data.destinationValue;
  const fallbackVal = data.fallbackType === "HANGUP" ? null : data.fallbackValue ?? null;

  const graphCheck = await validateProposedRouteGraph(auth.company.id, (g) => ({
    ...g,
    inboundRoutes: [
      ...g.inboundRoutes,
      {
        id: "proposed",
        name: data.name,
        destinationType: data.destinationType,
        destinationValue: destVal,
        fallbackType: data.fallbackType,
        fallbackValue: fallbackVal,
        enabled: data.enabled,
      },
    ],
  }));
  if (!graphCheck.valid) {
    return apiError("VALIDATION_ERROR", graphCheck.errors[0], 400, requestId, {
      errors: graphCheck.errors,
    });
  }

  const created = await prisma.inboundRoute.create({
    data: {
      companyId: auth.company.id,
      instanceId: (process.env.PBX_INSTANCE_ID ?? "gta-pbx-lab").trim(),
      name: data.name,
      didPattern: data.didPattern,
      trunkId: data.trunkId ?? null,
      priority: data.priority,
      destinationType: data.destinationType,
      destinationValue: destVal,
      fallbackType: data.fallbackType,
      fallbackValue: fallbackVal,
      enabled: data.enabled,
    },
    include: { trunk: { select: { name: true } } },
  });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "routes.inbound.create",
    targetType: "InboundRoute",
    targetId: created.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: {
      didPattern: created.didPattern,
      destination: `${created.destinationType}:${created.destinationValue}`,
      fallback: `${created.fallbackType}:${created.fallbackValue ?? ""}`,
      priority: created.priority,
    },
  });

  return apiOk(
    {
      id: created.id,
      name: created.name,
      didPattern: created.didPattern,
      trunkId: created.trunkId,
      trunkName: created.trunk?.name ?? null,
      priority: created.priority,
      destinationType: created.destinationType,
      destinationValue: created.destinationValue,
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
