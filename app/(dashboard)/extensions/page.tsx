import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { prisma } from "@/server/db";
import { hasPermission } from "@/lib/rbac";
import { callAgentConfigValidate, fetchPbxAgentState } from "@/server/pbx-client";
import { ExtensionsView } from "@/components/pbx/extensions-view";
import { PermissionDeniedState, Skeleton } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "Extensions",
};

async function ExtensionsContent() {
  const session = await getCurrentSession();
  if (!session) {
    redirect("/login");
  }

  if (!hasPermission(session.role, "pbx:read")) {
    return <PermissionDeniedState role={session.role} requiredScope="pbx:read" />;
  }

  const [rows, assignedMemberships, revisions, jobs, live, validation] = await Promise.all([
    prisma.extension.findMany({
      where: { companyId: session.company.id },
      orderBy: { number: "asc" },
    }),
    prisma.membership.findMany({
      where: { companyId: session.company.id, extensionNumber: { not: null } },
      include: { user: { select: { email: true } } },
    }),
    prisma.configRevision.findMany({
      where: { companyId: session.company.id },
      orderBy: { revisionNumber: "desc" },
      take: 15,
    }),
    prisma.configApplyJob.findMany({
      where: { companyId: session.company.id },
      include: { revision: { select: { revisionNumber: true } } },
      orderBy: { startedAt: "desc" },
      take: 15,
    }),
    fetchPbxAgentState(session.company.id, session.role, session.extensionNumber),
    callAgentConfigValidate(),
  ]);

  const liveMap = new Map(live.snapshot.endpoints.map((e) => [e.endpoint, e]));
  const assignedMap = new Map<string, string[]>();
  for (const m of assignedMemberships) {
    if (!m.extensionNumber) continue;
    const list = assignedMap.get(m.extensionNumber) ?? [];
    list.push(m.user.email);
    assignedMap.set(m.extensionNumber, list);
  }

  return (
    <ExtensionsView
      initialExtensions={rows.map((row) => {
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
      })}
      initialRevisions={revisions.map((r) => ({
        id: r.id,
        revisionNumber: r.revisionNumber,
        configHash: r.configHash,
        status: r.status,
        createdByEmail: r.createdByEmail,
        appliedAt: r.appliedAt?.toISOString() ?? null,
        createdAt: r.createdAt.toISOString(),
        extensionCount: Array.isArray(r.snapshotJson) ? r.snapshotJson.length : 0,
      }))}
      initialJobs={jobs.map((j) => ({
        id: j.id,
        operation: j.operation,
        status: j.status,
        revisionNumber: j.revision.revisionNumber,
        actorEmail: j.actorEmail,
        correlationId: j.correlationId,
        activeCallsDuringReload: j.activeCallsDuringReload,
        failureReason: j.failureReason,
        startedAt: j.startedAt.toISOString(),
        finishedAt: j.finishedAt?.toISOString() ?? null,
      }))}
      initialValidation={validation.data}
      agentReachable={live.reachable && validation.reachable}
      canWrite={hasPermission(session.role, "pbx:write")}
      timezone={session.company.timezone}
    />
  );
}

export default function ExtensionsPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-44" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-72 w-full" />
        </div>
      }
    >
      <ExtensionsContent />
    </Suspense>
  );
}
