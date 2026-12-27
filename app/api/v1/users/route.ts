import type { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { apiError, apiOk } from "@/lib/api-response";
import { createUserSchema, roleSchema } from "@/lib/validation";
import { hashPassword } from "@/lib/password";
import { getClientIp, isSameOriginRequest, requireApiAuth } from "@/server/auth";
import { writeAuditLog } from "@/server/audit";

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, "users:read");
  if (!result.ok) {
    return result.response;
  }

  const q = req.nextUrl.searchParams.get("q")?.trim().slice(0, 100) ?? "";
  const roleParam = req.nextUrl.searchParams.get("role")?.trim();
  const parsedRole = roleParam ? roleSchema.safeParse(roleParam) : null;

  const memberships = await prisma.membership.findMany({
    where: {
      companyId: result.auth.company.id,
      ...(parsedRole?.success ? { role: parsedRole.data } : {}),
      ...(q
        ? {
            user: {
              OR: [
                { email: { contains: q, mode: "insensitive" } },
                { displayName: { contains: q, mode: "insensitive" } },
              ],
            },
          }
        : {}),
    },
    include: {
      user: {
        select: {
          id: true,
          email: true,
          displayName: true,
          isActive: true,
          lastLoginAt: true,
          createdAt: true,
        },
      },
    },
    orderBy: [{ role: "asc" }, { createdAt: "asc" }],
  });

  return apiOk(
    {
      users: memberships.map((m) => ({
        id: m.user.id,
        email: m.user.email,
        displayName: m.user.displayName,
        role: m.role,
        extensionNumber: m.extensionNumber,
        isActive: m.user.isActive,
        lastLoginAt: m.user.lastLoginAt?.toISOString() ?? null,
        createdAt: m.user.createdAt.toISOString(),
      })),
    },
    result.requestId,
  );
}

export async function POST(req: NextRequest) {
  const result = await requireApiAuth(req, "users:write");
  if (!result.ok) {
    return result.response;
  }

  if (!isSameOriginRequest(req)) {
    return apiError("CSRF_ERROR", "Cross-origin mutation blocked.", 403, result.requestId);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("VALIDATION_ERROR", "Invalid JSON payload.", 400, result.requestId);
  }

  const parsed = createUserSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(
      "VALIDATION_ERROR",
      "Please correct the highlighted user fields.",
      400,
      result.requestId,
      { fieldErrors: parsed.error.flatten().fieldErrors },
    );
  }

  const existing = await prisma.user.findUnique({
    where: { email: parsed.data.email },
    select: { id: true },
  });
  if (existing) {
    return apiError("CONFLICT", "A user with this email already exists.", 409, result.requestId);
  }

  const passwordHash = await hashPassword(parsed.data.password);
  const extensionNumber = parsed.data.extensionNumber?.trim() || null;

  const created = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        email: parsed.data.email,
        displayName: parsed.data.displayName,
        passwordHash,
        isActive: true,
      },
      select: {
        id: true,
        email: true,
        displayName: true,
        isActive: true,
        lastLoginAt: true,
        createdAt: true,
      },
    });

    const membership = await tx.membership.create({
      data: {
        userId: user.id,
        companyId: result.auth.company.id,
        role: parsed.data.role,
        extensionNumber,
      },
    });

    return { user, membership };
  });

  await writeAuditLog({
    companyId: result.auth.company.id,
    actorUserId: result.auth.user.id,
    actorEmail: result.auth.user.email,
    action: "users.create",
    targetType: "User",
    targetId: created.user.id,
    result: "SUCCESS",
    correlationId: result.requestId,
    ipAddress: getClientIp(req.headers),
    metadata: {
      email: created.user.email,
      role: created.membership.role,
      extensionNumber: created.membership.extensionNumber,
    },
  });

  return apiOk(
    {
      id: created.user.id,
      email: created.user.email,
      displayName: created.user.displayName,
      role: created.membership.role,
      extensionNumber: created.membership.extensionNumber,
      isActive: created.user.isActive,
      lastLoginAt: null,
      createdAt: created.user.createdAt.toISOString(),
    },
    result.requestId,
    201,
  );
}
