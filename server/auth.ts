import "server-only";
import { cookies } from "next/headers";
import { connection, type NextRequest } from "next/server";
import { prisma } from "./db";
import { generateSessionToken, hashSessionToken } from "@/lib/password";
import {
  getPermissionsForRole,
  hasPermission,
  type Permission,
  type RoleName,
} from "@/lib/rbac";
import { apiError, makeRequestId } from "@/lib/api-response";

export const SESSION_COOKIE_NAME = "gta_pbx_session";

export interface AuthenticatedContext {
  sessionId: string;
  expiresAt: string;
  user: {
    id: string;
    email: string;
    displayName: string;
    lastLoginAt: string | null;
  };
  company: {
    id: string;
    slug: string;
    name: string;
    timezone: string;
    recordingEnabled: boolean;
    recordingConsentRequired: boolean;
    retentionDays: number;
    sessionTtlHours: number;
    version: number;
  };
  role: RoleName;
  extensionNumber: string | null;
  permissions: readonly Permission[];
}

// In-memory login throttling (sliding window: max 8 failures per 5 min per key)
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 8;
const loginAttempts = new Map<string, number[]>();

export function checkLoginRateLimit(key: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const recent = (loginAttempts.get(key) ?? []).filter((ts) => now - ts < LOGIN_WINDOW_MS);
  loginAttempts.set(key, recent);
  if (recent.length >= LOGIN_MAX_ATTEMPTS) {
    const oldest = recent[0];
    const retryAfterSec = Math.max(1, Math.ceil((LOGIN_WINDOW_MS - (now - oldest)) / 1000));
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordFailedLoginAttempt(key: string): void {
  const now = Date.now();
  const recent = (loginAttempts.get(key) ?? []).filter((ts) => now - ts < LOGIN_WINDOW_MS);
  recent.push(now);
  loginAttempts.set(key, recent);
}

export function clearLoginAttempts(key: string): void {
  loginAttempts.delete(key);
}

export function getClientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim().slice(0, 64);
  }
  const realIp = headers.get("x-real-ip");
  if (realIp) {
    return realIp.trim().slice(0, 64);
  }
  return "127.0.0.1";
}

export function isSameOriginRequest(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) {
    // Non-browser clients or same-origin requests without Origin header are allowed only if no cross-site Sec-Fetch-Site
    const fetchSite = req.headers.get("sec-fetch-site");
    return !fetchSite || fetchSite === "same-origin" || fetchSite === "none";
  }

  try {
    const originUrl = new URL(origin);
    const host = req.headers.get("host");
    if (host && originUrl.host === host) {
      return true;
    }
    const appUrl = process.env.APP_URL;
    if (appUrl && originUrl.origin === new URL(appUrl).origin) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function getSessionCookieOptions(expiresAt: Date) {
  const isHttps =
    process.env.NODE_ENV === "production" &&
    (process.env.APP_URL ?? "").toLowerCase().startsWith("https://");

  return {
    name: SESSION_COOKIE_NAME,
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isHttps,
    path: "/",
    expires: expiresAt,
  };
}

export async function createUserSession(params: {
  userId: string;
  companyId: string;
  sessionTtlHours: number;
  ipAddress: string;
  userAgent: string;
}): Promise<{ rawToken: string; sessionId: string; expiresAt: Date }> {
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + params.sessionTtlHours * 60 * 60 * 1000);

  const session = await prisma.session.create({
    data: {
      tokenHash,
      userId: params.userId,
      companyId: params.companyId,
      expiresAt,
      ipAddress: params.ipAddress.slice(0, 64),
      userAgent: params.userAgent.slice(0, 512),
    },
  });

  await prisma.user.update({
    where: { id: params.userId },
    data: { lastLoginAt: new Date() },
  });

  return { rawToken, sessionId: session.id, expiresAt };
}

export async function resolveSessionFromToken(
  rawToken: string | undefined,
): Promise<AuthenticatedContext | null> {
  if (!rawToken || rawToken.length < 20) {
    return null;
  }

  const tokenHash = hashSessionToken(rawToken);
  const now = new Date();

  const session = await prisma.session.findUnique({
    where: { tokenHash },
    include: {
      user: true,
      company: true,
    },
  });

  if (!session) {
    return null;
  }
  if (session.revokedAt !== null || session.expiresAt <= now || !session.user.isActive) {
    return null;
  }

  const membership = await prisma.membership.findUnique({
    where: {
      userId_companyId: {
        userId: session.userId,
        companyId: session.companyId,
      },
    },
  });

  if (!membership) {
    return null;
  }

  // Throttle lastSeenAt updates to avoid DB write on every request (> 5 min interval)
  if (now.getTime() - session.lastSeenAt.getTime() > 5 * 60 * 1000) {
    await prisma.session
      .update({
        where: { id: session.id },
        data: { lastSeenAt: now },
      })
      .catch(() => {});
  }

  const role = membership.role as RoleName;

  return {
    sessionId: session.id,
    expiresAt: session.expiresAt.toISOString(),
    user: {
      id: session.user.id,
      email: session.user.email,
      displayName: session.user.displayName,
      lastLoginAt: session.user.lastLoginAt?.toISOString() ?? null,
    },
    company: {
      id: session.company.id,
      slug: session.company.slug,
      name: session.company.name,
      timezone: session.company.timezone,
      recordingEnabled: session.company.recordingEnabled,
      recordingConsentRequired: session.company.recordingConsentRequired,
      retentionDays: session.company.retentionDays,
      sessionTtlHours: session.company.sessionTtlHours,
      version: session.company.version,
    },
    role,
    extensionNumber: membership.extensionNumber,
    permissions: getPermissionsForRole(role),
  };
}

export async function getCurrentSession(): Promise<AuthenticatedContext | null> {
  await connection();
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  return resolveSessionFromToken(token);
}

export async function requireApiAuth(
  req: NextRequest,
  requiredPermission?: Permission,
): Promise<
  | { ok: true; auth: AuthenticatedContext; requestId: string }
  | { ok: false; response: ReturnType<typeof apiError> }
> {
  const requestId = makeRequestId(req.headers);
  const rawToken = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  const auth = await resolveSessionFromToken(rawToken);

  if (!auth) {
    return {
      ok: false,
      response: apiError(
        "UNAUTHORIZED",
        "Authentication is required. Your session may have expired.",
        401,
        requestId,
      ),
    };
  }

  if (requiredPermission && !hasPermission(auth.role, requiredPermission)) {
    return {
      ok: false,
      response: apiError(
        "FORBIDDEN",
        `Your role (${auth.role}) does not have permission for this action (${requiredPermission}).`,
        403,
        requestId,
      ),
    };
  }

  return { ok: true, auth, requestId };
}
