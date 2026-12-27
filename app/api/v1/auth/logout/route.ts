import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { hashSessionToken } from "@/lib/password";
import { apiError, apiOk, makeRequestId } from "@/lib/api-response";
import {
  getClientIp,
  isSameOriginRequest,
  resolveSessionFromToken,
  SESSION_COOKIE_NAME,
} from "@/server/auth";
import { writeAuditLog } from "@/server/audit";

export async function POST(req: NextRequest) {
  const requestId = makeRequestId(req.headers);

  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin logout requests are not allowed.", 403, requestId);
  }

  const rawToken = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (rawToken) {
    const existing = await resolveSessionFromToken(rawToken);
    const tokenHash = hashSessionToken(rawToken);
    await prisma.session
      .updateMany({
        where: { tokenHash, revokedAt: null },
        data: { revokedAt: new Date() },
      })
      .catch(() => {});

    if (existing) {
      await writeAuditLog({
        companyId: existing.company.id,
        actorUserId: existing.user.id,
        actorEmail: existing.user.email,
        action: "auth.logout",
        targetType: "Session",
        targetId: existing.sessionId,
        result: "SUCCESS",
        correlationId: requestId,
        ipAddress: getClientIp(req.headers),
      });
    }
  }

  const response = apiOk({ loggedOut: true }, requestId);
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    expires: new Date(0),
  });
  return response;
}
