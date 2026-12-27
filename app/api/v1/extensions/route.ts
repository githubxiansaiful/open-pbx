import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { createExtensionSchema } from "@/lib/validation";
import { encryptSecret, generateSipSecret, generateVoicemailPin } from "@/lib/crypto";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import { fetchPbxAgentState } from "@/server/pbx-client";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, "pbx:read");
  if (!result.ok) {
    return result.response;
  }

  const { auth, requestId } = result;
  const q = req.nextUrl.searchParams.get("q")?.trim().slice(0, 80) ?? "";

  const [rows, assignedMemberships, live] = await Promise.all([
    prisma.extension.findMany({
      where: {
        companyId: auth.company.id,
        ...(q
          ? {
              OR: [
                { number: { contains: q, mode: "insensitive" } },
                { displayName: { contains: q, mode: "insensitive" } },
                { callerIdName: { contains: q, mode: "insensitive" } },
              ],
            }
          : {}),
      },
      orderBy: { number: "asc" },
    }),
    prisma.membership.findMany({
      where: {
        companyId: auth.company.id,
        extensionNumber: { not: null },
      },
      include: {
        user: { select: { displayName: true, email: true } },
      },
    }),
    fetchPbxAgentState(auth.company.id, auth.role, auth.extensionNumber),
  ]);

  const liveMap = new Map(live.snapshot.endpoints.map((e) => [e.endpoint, e]));
  const assignedMap = new Map<string, string[]>();
  for (const m of assignedMemberships) {
    if (!m.extensionNumber) continue;
    const list = assignedMap.get(m.extensionNumber) ?? [];
    list.push(m.user.email);
    assignedMap.set(m.extensionNumber, list);
  }

  // Strictly omit sipSecretEncrypted, webrtcSecretEncrypted, and voicemailPinEncrypted from list API!
  return apiOk(
    {
      agentReachable: live.reachable,
      amiStatus: live.snapshot.amiStatus,
      extensions: rows.map((row) => {
        const ep = liveMap.get(row.number);
        return {
          id: row.id,
          instanceId: row.instanceId,
          number: row.number,
          displayName: row.displayName,
          callerIdName: row.callerIdName,
          callerIdNumber: row.callerIdNumber,
          sipUsername: row.sipUsername,
          secretVersion: row.secretVersion,
          webrtcSecretVersion: row.webrtcSecretVersion,
          webrtcEnabled: row.webrtcEnabled,
          voicemailEnabled: row.voicemailEnabled,
          hasVoicemailPin: Boolean(row.voicemailPinEncrypted),
          outboundPermission: row.outboundPermission,
          maxContacts: row.maxContacts,
          enabled: row.enabled,
          version: row.version,
          assignedUsers: assignedMap.get(row.number) ?? [],
          liveStatus: ep?.state ?? (row.enabled ? "unregistered" : "offline"),
          contactStatus: ep?.contactStatus ?? null,
          rttMs: ep?.rttMs ?? null,
          updatedAt: row.updatedAt.toISOString(),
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

  const parsed = createExtensionSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(
      "VALIDATION_ERROR",
      "Invalid extension configuration.",
      400,
      requestId,
      { fieldErrors: parsed.error.flatten().fieldErrors },
    );
  }

  const data = parsed.data;
  const instanceId = (process.env.PBX_INSTANCE_ID ?? "gta-pbx-lab").trim();

  const existing = await prisma.extension.findFirst({
    where: {
      OR: [
        { companyId: auth.company.id, number: data.number },
        { instanceId, sipUsername: data.number },
      ],
    },
    select: { id: true, number: true },
  });

  if (existing) {
    return apiError(
      "CONFLICT",
      `Extension ${data.number} already exists on this PBX instance.`,
      409,
      requestId,
    );
  }

  const sipSecret = generateSipSecret(20);
  const webrtcSecret = generateSipSecret(20);
  const vmPin = data.voicemailEnabled
    ? data.voicemailPin?.trim() || generateVoicemailPin(4)
    : null;

  const created = await prisma.extension.create({
    data: {
      companyId: auth.company.id,
      instanceId,
      number: data.number,
      displayName: data.displayName,
      callerIdName: data.callerIdName ?? data.displayName,
      callerIdNumber: data.callerIdNumber ?? data.number,
      sipUsername: data.number,
      sipSecretEncrypted: encryptSecret(sipSecret),
      secretVersion: 1,
      webrtcSecretEncrypted: encryptSecret(webrtcSecret),
      webrtcSecretVersion: 1,
      voicemailEnabled: data.voicemailEnabled,
      voicemailPinEncrypted: vmPin ? encryptSecret(vmPin) : null,
      outboundPermission: data.outboundPermission,
      maxContacts: data.maxContacts,
      webrtcEnabled: data.webrtcEnabled,
      enabled: data.enabled,
    },
  });

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "extensions.create",
    targetType: "Extension",
    targetId: created.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: {
      number: created.number,
      displayName: created.displayName,
      voicemailEnabled: created.voicemailEnabled,
      webrtcEnabled: created.webrtcEnabled,
      outboundPermission: created.outboundPermission,
      enabled: created.enabled,
    },
  });

  // One-time secret reveal on creation only (draft until applied to Asterisk)
  return apiOk(
    {
      extension: {
        id: created.id,
        instanceId: created.instanceId,
        number: created.number,
        displayName: created.displayName,
        callerIdName: created.callerIdName,
        callerIdNumber: created.callerIdNumber,
        sipUsername: created.sipUsername,
        secretVersion: created.secretVersion,
        webrtcSecretVersion: created.webrtcSecretVersion,
        webrtcEnabled: created.webrtcEnabled,
        voicemailEnabled: created.voicemailEnabled,
        hasVoicemailPin: Boolean(created.voicemailPinEncrypted),
        outboundPermission: created.outboundPermission,
        maxContacts: created.maxContacts,
        enabled: created.enabled,
        version: created.version,
        assignedUsers: [],
        liveStatus: "unregistered",
        contactStatus: null,
        rttMs: null,
        updatedAt: created.updatedAt.toISOString(),
      },
      appliedToAsterisk: false,
      syncStatus: "PENDING_APPLY",
      oneTimeCredentials: {
        scope: "sip" as const,
        sipUsername: created.sipUsername,
        sipSecret,
        webrtcUsername: created.webrtcEnabled ? `${created.sipUsername}-webrtc` : null,
        webrtcSecret: created.webrtcEnabled ? webrtcSecret : null,
        voicemailPin: vmPin,
        sipPort: Number(process.env.ASTERISK_SIP_PORT ?? "5062"),
      },
    },
    requestId,
    201,
  );
}
