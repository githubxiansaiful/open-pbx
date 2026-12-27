import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { prisma } from "@/server/db";
import { hasPermission, type RoleName } from "@/lib/rbac";
import { UsersView } from "@/components/users/users-view";
import { PermissionDeniedState, Skeleton } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "Users & Roles",
};

async function UsersContent() {
  const session = await getCurrentSession();
  if (!session) {
    redirect("/login");
  }

  if (!hasPermission(session.role, "users:read")) {
    return <PermissionDeniedState role={session.role} requiredScope="users:read" />;
  }

  const memberships = await prisma.membership.findMany({
    where: { companyId: session.company.id },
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

  return (
    <UsersView
      initialUsers={memberships.map((m) => ({
        id: m.user.id,
        email: m.user.email,
        displayName: m.user.displayName,
        role: m.role as RoleName,
        extensionNumber: m.extensionNumber,
        isActive: m.user.isActive,
        lastLoginAt: m.user.lastLoginAt?.toISOString() ?? null,
        createdAt: m.user.createdAt.toISOString(),
      }))}
      canManage={hasPermission(session.role, "users:write")}
      currentUserId={session.user.id}
      timezone={session.company.timezone}
    />
  );
}

export default function UsersPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-44" />
          <Skeleton className="h-72 w-full" />
        </div>
      }
    >
      <UsersContent />
    </Suspense>
  );
}
