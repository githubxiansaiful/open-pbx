import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { verifyPassword } from "@/lib/password";
import { loginSchema } from "@/lib/validation";
import { apiError, apiOk, makeRequestId } from "@/lib/api-response";
import {
  checkLoginRateLimit,
  clearLoginAttempts,
  createUserSession,
  getClientIp,
  getSessionCookieOptions,
  isSameOriginRequest,
  recordFailedLoginAttempt,
} from "@/server/auth";
import { writeAuditLog } from "@/server/audit";
import { getPermissionsForRole, type RoleName } from "@/lib/rbac";

export async function POST(req: NextRequest) {
  const requestId = makeRequestId(req.headers);

  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin login requests are not allowed.", 403, requestId);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("VALIDATION_ERROR", "Invalid JSON payload.", 400, requestId);
  }

  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(
      "VALIDATION_ERROR",
      "Please provide a valid email and password.",
      400,
      requestId,
      { fieldErrors: parsed.error.flatten().fieldErrors },
    );
  }

  const email = parsed.data.email.toLowerCase();
  const ip = getClientIp(req.headers);
  const rateKey = `${ip}:${email}`;

  const rate = checkLoginRateLimit(rateKey);
  if (!rate.allowed) {
    return apiError(
      "RATE_LIMITED",
      `Too many login attempts. Please wait ${rate.retryAfterSec} seconds before trying again.`,
      429,
      requestId,
      { retryAfterSec: rate.retryAfterSec },
      { "retry-after": String(rate.retryAfterSec) },
    );
  }

  const user = await prisma.user.findUnique({
    where: { email },
    include: {
      memberships: {
        include: { company: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  if (!user || !user.isActive || user.memberships.length === 0) {
    recordFailedLoginAttempt(rateKey);
    const defaultCompany = await prisma.company.findFirst({ select: { id: true } });
    if (defaultCompany) {
      await writeAuditLog({
        companyId: defaultCompany.id,
        actorEmail: email,
        action: "auth.login",
        targetType: "Session",
        result: "FAILURE",
        correlationId: requestId,
        ipAddress: ip,
        metadata: { reason: "invalid_credentials_or_inactive" },
      });
    }
    return apiError("UNAUTHORIZED", "Invalid email or password.", 401, requestId);
  }

  const valid = await verifyPassword(parsed.data.password, user.passwordHash);
  if (!valid) {
    recordFailedLoginAttempt(rateKey);
    await writeAuditLog({
      companyId: user.memberships[0].companyId,
      actorUserId: user.id,
      actorEmail: user.email,
      action: "auth.login",
      targetType: "Session",
      result: "FAILURE",
      correlationId: requestId,
      ipAddress: ip,
      metadata: { reason: "invalid_password" },
    });
    return apiError("UNAUTHORIZED", "Invalid email or password.", 401, requestId);
  }

  clearLoginAttempts(rateKey);
  const membership = user.memberships[0];
  const company = membership.company;
  const userAgent = req.headers.get("user-agent") ?? "";

  const { rawToken, sessionId, expiresAt } = await createUserSession({
    userId: user.id,
    companyId: company.id,
    sessionTtlHours: company.sessionTtlHours,
    ipAddress: ip,
    userAgent,
  });

  await writeAuditLog({
    companyId: company.id,
    actorUserId: user.id,
    actorEmail: user.email,
    action: "auth.login",
    targetType: "Session",
    targetId: sessionId,
    result: "SUCCESS",
    correlationId: requestId,
    ipAddress: ip,
    metadata: { role: membership.role },
  });

  const role = membership.role as RoleName;
  const response = apiOk(
    {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
      },
      company: {
        id: company.id,
        slug: company.slug,
        name: company.name,
        timezone: company.timezone,
      },
      role,
      permissions: getPermissionsForRole(role),
      expiresAt: expiresAt.toISOString(),
    },
    requestId,
  );

  const cookieOpts = getSessionCookieOptions(expiresAt);
  response.cookies.set(cookieOpts.name, rawToken, {
    httpOnly: cookieOpts.httpOnly,
    sameSite: cookieOpts.sameSite,
    secure: cookieOpts.secure,
    path: cookieOpts.path,
    expires: cookieOpts.expires,
  });

  return response;
}
