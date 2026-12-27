import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { createTrunkSchema } from "@/lib/validation";
import { encryptSecret } from "@/lib/crypto";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import { fetchPbxAgentState } from "@/server/pbx-client";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, "pbx:read");
  if (!result.ok) {
    return result.response;
  }

  const { auth, requestId } = result;
  const [rows, live] = await Promise.all([
    prisma.trunk.findMany({
      where: { companyId: auth.company.id },
      include: {
        _count: {
          select: {
            inboundRoutes: true,
            primaryOutboundRoutes: true,
            secondaryOutboundRoutes: true,
          },
        },
      },
      orderBy: { name: "asc" },
    }),
    fetchPbxAgentState(auth.company.id, auth.role, auth.extensionNumber),
  ]);

  const liveMap = new Map(live.snapshot.endpoints.map((e) => [e.endpoint, e]));

  // Strictly mask all trunk secrets — never return secretEncrypted or plaintext secret
  return apiOk(
    {
      agentReachable: live.reachable,
      trunks: rows.map((t) => {
        const ep = liveMap.get(`trunk-${t.slug}`);
        return {
          id: t.id,
          name: t.name,
          slug: t.slug,
          providerType: t.providerType,
          host: t.host,
          port: t.port,
          transport: t.transport,
          username: t.username,
          hasSecret: Boolean(t.secretEncrypted),
          secretMasked: t.secretEncrypted ? "••••••••••••" : null,
          fromDomain: t.fromDomain,
          outboundCallerId: t.outboundCallerId,
          callerIdPolicy: t.callerIdPolicy,
          matchIp: t.matchIp,
          maxChannels: t.maxChannels,
          enabled: t.enabled,
          version: t.version,
          inboundRouteCount: t._count.inboundRoutes,
          outboundRouteCount:
            t._count.primaryOutboundRoutes + t._count.secondaryOutboundRoutes,
          liveStatus: ep?.state ?? (t.enabled ? "unregistered" : "offline"),
          contactStatus: ep?.contactStatus ?? null,
          rttMs: ep?.rttMs ?? null,
          updatedAt: t.updatedAt.toISOString(),
        };
      }),
    },
    requestId,
  );
}

export async function POST(req: NextRequest) {
  const result = await requireApiAuth(req, "pbx:write");
  if (!result.ok) {
    return result.response;
  }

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

  const parsed = createTrunkSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(
      "VALIDATION_ERROR",
      "Invalid trunk configuration.",
      400,
      requestId,
      { fieldErrors: parsed.error.flatten().fieldErrors },
    );
  }

  const data = parsed.data;
  const instanceId = (process.env.PBX_INSTANCE_ID ?? "gta-pbx-lab").trim();

  const existing = await prisma.trunk.findFirst({
    where: {
      OR: [
        { companyId: auth.company.id, slug: data.slug },
        { instanceId, slug: data.slug },
      ],
    },
    select: { id: true },
  });
  if (existing) {
    return apiError("CONFLICT", `Trunk slug '${data.slug}' already exists.`, 409, requestId);
  }

  const created = await prisma.trunk.create({
    data: {
      companyId: auth.company.id,
      instanceId,
      name: data.name,
      slug: data.slug,
      providerType: data.providerType,
      host: data.host,
      port: data.port,
      transport: data.transport,
      username: data.username?.trim() || null,
      secretEncrypted: data.secret?.trim() ? encryptSecret(data.secret.trim()) : null,
      fromDomain: data.fromDomain?.trim() || null,
      outboundCallerId: data.outboundCallerId?.trim() || null,
      callerIdPolicy: data.callerIdPolicy,
      matchIp: data.matchIp?.trim() || null,
      maxChannels: data.maxChannels,
      enabled: data.enabled,
    },
  });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "trunks.create",
    targetType: "Trunk",
    targetId: created.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: {
      slug: created.slug,
      providerType: created.providerType,
      host: created.host,
      port: created.port,
      hasSecret: Boolean(created.secretEncrypted),
      maxChannels: created.maxChannels,
    },
  });

  return apiOk(
    {
      id: created.id,
      name: created.name,
      slug: created.slug,
      providerType: created.providerType,
      host: created.host,
      port: created.port,
      transport: created.transport,
      username: created.username,
      hasSecret: Boolean(created.secretEncrypted),
      secretMasked: created.secretEncrypted ? "••••••••••••" : null,
      fromDomain: created.fromDomain,
      outboundCallerId: created.outboundCallerId,
      callerIdPolicy: created.callerIdPolicy,
      matchIp: created.matchIp,
      maxChannels: created.maxChannels,
      enabled: created.enabled,
      version: created.version,
      inboundRouteCount: 0,
      outboundRouteCount: 0,
      liveStatus: "unregistered",
      contactStatus: null,
      rttMs: null,
      updatedAt: created.updatedAt.toISOString(),
    },
    requestId,
    201,
  );
}
