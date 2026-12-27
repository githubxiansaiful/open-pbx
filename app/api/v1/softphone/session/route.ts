import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { decryptSecret } from "@/lib/crypto";
import {
  BROWSER_SOFTPHONE_LIMITATIONS,
  buildIceServersFromEnv,
  resolveSoftphoneWebSocketUrls,
  type SoftphoneSessionPayload,
} from "@/lib/webrtc-config";
import { getClientIp, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";

const EXT_RE = /^[1-9]\d{2,5}$/;

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, "softphone:use");
  if (!result.ok) return result.response;

  const { auth, requestId } = result;
  const requestedExt = req.nextUrl.searchParams.get("extension")?.trim() || null;

  let targetNumber: string | null = null;
  if (auth.role === "AGENT") {
    if (!auth.extensionNumber) {
      return apiError(
        "VALIDATION_ERROR",
        "No extension is assigned to your user account. Ask an administrator to assign an extension.",
        400,
        requestId,
      );
    }
    if (requestedExt && requestedExt !== auth.extensionNumber) {
      await writeAuditLog({
        companyId: auth.company.id,
        actorUserId: auth.user.id,
        actorEmail: auth.user.email,
        action: "softphone.session.issue",
        targetType: "Extension",
        targetId: requestedExt,
        result: "DENIED",
        correlationId: requestId,
        ipAddress: getClientIp(req.headers),
        metadata: {
          reason: "agent_cross_extension_denied",
          assignedExtension: auth.extensionNumber,
        },
      });
      return apiError(
        "FORBIDDEN",
        "Agents may only register their own assigned extension.",
        403,
        requestId,
      );
    }
    targetNumber = auth.extensionNumber;
  } else {
    // ADMIN / MANAGER: use requested extension, assigned extension, or first enabled WebRTC extension
    if (requestedExt && EXT_RE.test(requestedExt)) {
      targetNumber = requestedExt;
    } else if (auth.extensionNumber) {
      targetNumber = auth.extensionNumber;
    }
  }

  const ext = targetNumber
    ? await prisma.extension.findFirst({
        where: {
          companyId: auth.company.id,
          number: targetNumber,
          enabled: true,
          webrtcEnabled: true,
        },
      })
    : await prisma.extension.findFirst({
        where: {
          companyId: auth.company.id,
          enabled: true,
          webrtcEnabled: true,
        },
        orderBy: { number: "asc" },
      });

  if (!ext) {
    return apiError(
      "NOT_FOUND",
      targetNumber
        ? `WebRTC-enabled extension ${targetNumber} was not found or is disabled.`
        : "No WebRTC-enabled extensions are available.",
      404,
      requestId,
    );
  }

  const proto = req.headers.get("x-forwarded-proto") ?? req.nextUrl.protocol.replace(":", "");
  const isHttps = proto === "https";
  const urls = resolveSoftphoneWebSocketUrls(process.env, isHttps);
  const iceServers = buildIceServersFromEnv(process.env);
  const sipDomain = (process.env.ASTERISK_EXTERNAL_IP ?? "127.0.0.1").trim();

  await writeAuditLog({
    companyId: auth.company.id,
    actorUserId: auth.user.id,
    actorEmail: auth.user.email,
    action: "softphone.session.issue",
    targetType: "Extension",
    targetId: ext.id,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: getClientIp(req.headers),
    metadata: {
      extensionNumber: ext.number,
      sipUsername: `${ext.sipUsername}-webrtc`,
      transport: isHttps ? "wss" : "ws",
    },
  });

  const webrtcSecret = ext.webrtcSecretEncrypted
    ? decryptSecret(ext.webrtcSecretEncrypted)
    : decryptSecret(ext.sipSecretEncrypted);

  const payload: SoftphoneSessionPayload = {
    extensionNumber: ext.number,
    displayName: ext.displayName,
    sipUsername: `${ext.sipUsername}-webrtc`,
    sipSecret: webrtcSecret,
    sipDomain,
    wsServerUrl: urls.wsServerUrl,
    wssServerUrl: urls.wssServerUrl,
    preferredTransportUrl: urls.preferredTransportUrl,
    iceServers,
    browserLimitations: BROWSER_SOFTPHONE_LIMITATIONS,
  };

  return apiOk(payload, requestId);
}
