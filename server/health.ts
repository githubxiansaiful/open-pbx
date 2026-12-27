import "server-only";
import net from "node:net";
import { prisma } from "./db";
import { fetchPbxAgentHealth } from "./pbx-client";

export type ComponentHealthStatus = "healthy" | "degraded" | "offline" | "not_configured";

export interface HealthCheckItem {
  component: string;
  label: string;
  status: ComponentHealthStatus;
  latencyMs: number | null;
  summary: string;
  details?: Record<string, unknown>;
}

export interface SystemHealthReport {
  overallStatus: "healthy" | "degraded" | "offline";
  checkedAt: string;
  timezone: string;
  checks: HealthCheckItem[];
  telephonyRecords?: {
    cdrCount: number;
    celCount: number;
  };
  platformSummary: {
    activeSessions: number;
    totalUsers: number;
    nodeVersion: string;
    uptimeSeconds: number;
  };
}

async function probeAmiBanner(host: string, port: number): Promise<{
  status: ComponentHealthStatus;
  latencyMs: number;
  summary: string;
  banner?: string;
}> {
  const start = Date.now();
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let resolved = false;
    let buffer = "";

    const finish = (result: {
      status: ComponentHealthStatus;
      summary: string;
      banner?: string;
    }) => {
      if (resolved) return;
      resolved = true;
      socket.destroy();
      resolve({ ...result, latencyMs: Date.now() - start });
    };

    const timer = setTimeout(() => {
      finish({ status: "offline", summary: `AMI TCP probe timed out (${host}:${port})` });
    }, 2500);

    socket.on("error", (err) => {
      clearTimeout(timer);
      finish({
        status: "offline",
        summary: `Unable to reach Asterisk AMI on ${host}:${port} (${err.message})`,
      });
    });

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (buffer.includes("\r\n")) {
        clearTimeout(timer);
        const banner = buffer.split("\r\n")[0].trim();
        if (banner.startsWith("Asterisk Call Manager/")) {
          finish({
            status: "healthy",
            summary: `Reachable (${banner})`,
            banner,
          });
        } else {
          finish({
            status: "degraded",
            summary: "Unexpected banner received on AMI port",
          });
        }
      }
    });
  });
}

export async function collectSystemHealth(params: {
  companyId: string;
  timezone: string;
  includeDetails: boolean;
  persistSnapshot?: boolean;
}): Promise<SystemHealthReport> {
  const checkedAt = new Date();
  const checks: HealthCheckItem[] = [];

  // 1. PostgreSQL application database probe
  let dbHealthy = false;
  let activeSessions = 0;
  let totalUsers = 0;
  let cdrCount = 0;
  let celCount = 0;

  const dbStart = Date.now();
  try {
    await prisma.$queryRaw`SELECT 1`;
    const dbLatency = Date.now() - dbStart;
    dbHealthy = true;

    const [sessionCount, membershipCount] = await Promise.all([
      prisma.session.count({
        where: {
          companyId: params.companyId,
          revokedAt: null,
          expiresAt: { gt: checkedAt },
        },
      }),
      prisma.membership.count({
        where: { companyId: params.companyId },
      }),
    ]);
    activeSessions = sessionCount;
    totalUsers = membershipCount;

    // Read-only count of Asterisk ODBC CDR/CEL tables (permitted for gta_pbx_app)
    try {
      const cdrRes = await prisma.$queryRaw<Array<{ count: bigint }>>`
        SELECT COUNT(*)::bigint AS count FROM telephony.asterisk_cdr
      `;
      const celRes = await prisma.$queryRaw<Array<{ count: bigint }>>`
        SELECT COUNT(*)::bigint AS count FROM telephony.asterisk_cel
      `;
      cdrCount = Number(cdrRes[0]?.count ?? 0);
      celCount = Number(celRes[0]?.count ?? 0);
    } catch {
      // telephony schema may not exist on custom host DB overrides
    }

    checks.push({
      component: "postgresql",
      label: "PostgreSQL Database",
      status: "healthy",
      latencyMs: dbLatency,
      summary: `Connected and responsive (${dbLatency} ms)`,
      ...(params.includeDetails
        ? {
            details: {
              activeSessions,
              companyUsers: totalUsers,
              cdrRows: cdrCount,
              celRows: celCount,
            },
          }
        : {}),
    });
  } catch (err) {
    checks.push({
      component: "postgresql",
      label: "PostgreSQL Database",
      status: "offline",
      latencyMs: Date.now() - dbStart,
      summary: err instanceof Error ? err.message : "Database connection failed",
    });
  }

  // 2. Asterisk AMI short-lived reachability probe (not a persistent AMI connection)
  const amiHost = process.env.AMI_HOST ?? "127.0.0.1";
  const amiPort = Number(process.env.AMI_PORT ?? "5038");
  const amiProbe = await probeAmiBanner(amiHost, amiPort);
  checks.push({
    component: "asterisk_ami",
    label: "Asterisk Telephony Engine (AMI)",
    status: amiProbe.status,
    latencyMs: amiProbe.latencyMs,
    summary: amiProbe.summary,
    ...(params.includeDetails
      ? {
          details: {
            host: amiHost,
            port: amiPort,
            sipLabPort: Number(process.env.ASTERISK_SIP_PORT ?? "5062"),
            banner: amiProbe.banner ?? null,
          },
        }
      : {}),
  });

  // 3. Persistent PBX Agent service (live health probe)
  const agentHealth = await fetchPbxAgentHealth();
  const agentStatus: ComponentHealthStatus = !agentHealth.reachable
    ? "offline"
    : agentHealth.amiStatus === "connected" && !agentHealth.stale
      ? "healthy"
      : "degraded";

  checks.push({
    component: "pbx_agent",
    label: "Realtime PBX Agent Service",
    status: agentStatus,
    latencyMs: agentHealth.latencyMs,
    summary: !agentHealth.reachable
      ? `PBX agent unreachable (${agentHealth.lastError ?? "stopped"})`
      : agentHealth.amiStatus === "connected"
        ? `Connected (${agentHealth.endpointCount} endpoints, ${agentHealth.activeCallCount} active calls)`
        : `Agent reachable, AMI ${agentHealth.amiStatus} (${agentHealth.lastError ?? "reconnecting"})`,
    ...(params.includeDetails
      ? {
          details: {
            amiStatus: agentHealth.amiStatus,
            stale: agentHealth.stale,
            endpoints: agentHealth.endpointCount,
            activeCalls: agentHealth.activeCallCount,
            reconnectAttempts: agentHealth.reconnectAttempts,
            lastCdrRowId: agentHealth.checkpoint?.lastCdrRowId ?? "0",
          },
        }
      : {}),
  });

  // 4. Web Management API
  checks.push({
    component: "web_api",
    label: "Management Web & API",
    status: "healthy",
    latencyMs: 0,
    summary: `Next.js server active (uptime ${Math.floor(process.uptime())}s)`,
    ...(params.includeDetails
      ? {
          details: {
            nodeVersion: process.version,
            timezone: params.timezone,
          },
        }
      : {}),
  });

  const overallStatus: SystemHealthReport["overallStatus"] = !dbHealthy
    ? "offline"
    : amiProbe.status === "healthy" && agentStatus === "healthy"
      ? "healthy"
      : "degraded";

  if (params.persistSnapshot && dbHealthy) {
    await prisma.systemHealthSnapshot
      .createMany({
        data: checks.map((c) => ({
          companyId: params.companyId,
          component: c.component,
          status: c.status,
          latencyMs: c.latencyMs,
          details: { summary: c.summary },
          checkedAt,
        })),
      })
      .catch(() => {});
  }

  return {
    overallStatus,
    checkedAt: checkedAt.toISOString(),
    timezone: params.timezone,
    checks,
    ...(params.includeDetails ? { telephonyRecords: { cdrCount, celCount } } : {}),
    platformSummary: {
      activeSessions,
      totalUsers,
      nodeVersion: process.version,
      uptimeSeconds: Math.floor(process.uptime()),
    },
  };
}
