import crypto from "node:crypto";
import Fastify from "fastify";
import { PrismaClient } from "@prisma/client";
import { loadAgentEnv } from "./env.ts";
import { PersistentAmiAdapter } from "./ami-client.ts";
import { CdrCelReconciler } from "./cdr-reconciler.ts";
import { ExtensionProvisioner } from "./provisioner.ts";
import type { RealtimeEventEnvelope } from "../../packages/contracts/pbx.ts";

function isValidBearerToken(authHeader: string | undefined, expected: string): boolean {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return false;
  const provided = authHeader.slice(7).trim();
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function main() {
  const config = loadAgentEnv();
  const prisma = new PrismaClient();

  const company = await prisma.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { id: true, slug: true, name: true },
  });

  if (!company) {
    throw new Error("No company record found in PostgreSQL. Run `npm run seed:admin` first.");
  }

  const reconciler = new CdrCelReconciler(prisma, company.id, config.instanceId);
  const ami = new PersistentAmiAdapter({
    host: config.amiHost,
    port: config.amiPort,
    username: config.amiUsername,
    secret: config.amiSecret,
    instanceId: config.instanceId,
    companyId: company.id,
    onCallEnded: () => {
      void reconciler.reconcile().catch((err) => {
        console.error("[pbx-agent] Hangup-triggered reconciliation error:", err);
      });
    },
  });

  const provisioner = new ExtensionProvisioner(
    prisma,
    company.id,
    config.instanceId,
    config.generatedConfigDir,
    config.asteriskExternalIp,
    config.amiHost,
    config.amiPort,
    config.amiProvisionUsername,
    config.amiProvisionSecret,
    (payload, correlationId) => {
      ami.broadcastConfigEvent(payload, correlationId);
      setTimeout(() => ami.requestResnapshot(), 350);
    },
  );

  const fastify = Fastify({ logger: false });

  // Authenticate every /internal/* endpoint with private Bearer token
  fastify.addHook("preHandler", async (request, reply) => {
    if (!isValidBearerToken(request.headers.authorization, config.token)) {
      return reply.code(401).send({
        ok: false,
        error: { code: "UNAUTHORIZED", message: "Valid service token required." },
      });
    }
  });

  fastify.get("/internal/health", async () => {
    const checkpoint = await reconciler.getCheckpoint();
    const state = ami.getSnapshot(checkpoint);
    return {
      ok: true,
      service: "pbx-agent",
      instanceId: config.instanceId,
      companyId: company.id,
      amiStatus: state.amiStatus,
      stale: state.stale,
      lastConnectedAt: state.lastConnectedAt,
      lastSnapshotAt: state.lastSnapshotAt,
      lastEventAt: state.lastEventAt,
      reconnectAttempts: state.reconnectAttempts,
      lastError: state.lastError,
      endpointCount: state.endpoints.length,
      activeCallCount: state.liveCalls.length,
      checkpoint,
      uptimeSeconds: Math.floor(process.uptime()),
      checkedAt: new Date().toISOString(),
    };
  });

  fastify.get("/internal/state", async () => {
    const checkpoint = await reconciler.getCheckpoint();
    return {
      ok: true,
      data: ami.getSnapshot(checkpoint),
    };
  });

  fastify.post("/internal/reconcile", async (request) => {
    const body = (request.body as { fromRowId?: string | number } | undefined) ?? {};
    const override =
      body.fromRowId !== undefined ? BigInt(body.fromRowId) : undefined;
    const result = await reconciler.reconcile(override);
    return {
      ok: true,
      data: {
        processedCdrRows: result.processedCdrRows,
        reconciledSessions: result.reconciledSessions,
        lastRowId: result.lastRowId.toString(),
      },
    };
  });

  fastify.post("/internal/config/validate", async () => {
    const result = await provisioner.validateDesiredState();
    return { ok: true, data: result };
  });

  fastify.post("/internal/config/apply", async (request, reply) => {
    const body =
      (request.body as {
        actorUserId?: string | null;
        actorEmail?: string | null;
        correlationId?: string;
        simulateFailure?: boolean;
      }) ?? {};

    const checkpoint = await reconciler.getCheckpoint();
    const state = ami.getSnapshot(checkpoint);

    try {
      const outcome = await provisioner.applyDesiredState({
        actorUserId: body.actorUserId ?? null,
        actorEmail: body.actorEmail ?? null,
        correlationId: body.correlationId ?? crypto.randomUUID(),
        activeCallsDuringReload: state.liveCalls.length,
        simulateFailure: Boolean(body.simulateFailure),
      });

      if (!outcome.ok) {
        return reply.code(422).send({
          ok: false,
          error: {
            code: "APPLY_ROLLED_BACK",
            message: outcome.failureReason ?? "Apply failed and was automatically rolled back.",
          },
          data: outcome,
        });
      }

      return { ok: true, data: outcome };
    } catch (err) {
      const typed = err as Error & { statusCode?: number; validationErrors?: string[] };
      return reply.code(typed.statusCode ?? 500).send({
        ok: false,
        error: {
          code: typed.statusCode === 400 ? "VALIDATION_ERROR" : typed.statusCode === 409 ? "LOCKED" : "APPLY_ERROR",
          message: typed.message,
          ...(typed.validationErrors ? { details: { validationErrors: typed.validationErrors } } : {}),
        },
      });
    }
  });

  fastify.post("/internal/config/rollback", async (request, reply) => {
    const body =
      (request.body as {
        targetRevisionId?: string;
        actorUserId?: string | null;
        actorEmail?: string | null;
        correlationId?: string;
      }) ?? {};

    if (!body.targetRevisionId) {
      return reply.code(400).send({
        ok: false,
        error: { code: "VALIDATION_ERROR", message: "targetRevisionId is required." },
      });
    }

    const checkpoint = await reconciler.getCheckpoint();
    const state = ami.getSnapshot(checkpoint);

    try {
      const outcome = await provisioner.rollbackToRevision({
        targetRevisionId: body.targetRevisionId,
        actorUserId: body.actorUserId ?? null,
        actorEmail: body.actorEmail ?? null,
        correlationId: body.correlationId ?? crypto.randomUUID(),
        activeCallsDuringReload: state.liveCalls.length,
      });
      return { ok: true, data: outcome };
    } catch (err) {
      const typed = err as Error & { statusCode?: number };
      return reply.code(typed.statusCode ?? 500).send({
        ok: false,
        error: {
          code: typed.statusCode === 404 ? "NOT_FOUND" : typed.statusCode === 409 ? "CONFLICT" : "ROLLBACK_ERROR",
          message: typed.message,
        },
      });
    }
  });

  fastify.get("/internal/events", async (request, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    const writeEnvelope = (env: RealtimeEventEnvelope) => {
      if (res.writableEnded) return;
      res.write(`id: ${env.eventId}\nevent: ${env.type}\ndata: ${JSON.stringify(env)}\n\n`);
    };

    // Send immediate authoritative snapshot
    const checkpoint = await reconciler.getCheckpoint();
    writeEnvelope({
      version: 1,
      eventId: crypto.randomUUID(),
      instanceId: config.instanceId,
      companyId: company.id,
      type: "snapshot.sync",
      occurredAt: new Date().toISOString(),
      correlationId: crypto.randomUUID(),
      payload: ami.getSnapshot(checkpoint),
    });

    const unsubscribe = ami.subscribe(writeEnvelope);
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) {
        res.write(`: heartbeat ${new Date().toISOString()}\n\n`);
      }
    }, 15000);

    request.raw.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
      if (!res.writableEnded) {
        res.end();
      }
    });
  });

  ami.start();
  reconciler.start(config.reconcileIntervalMs);

  await fastify.listen({ host: config.host, port: config.port });
  console.log(
    `[pbx-agent] Listening privately on http://${config.host}:${config.port} (instance=${config.instanceId}, company=${company.slug})`,
  );

  const shutdown = async () => {
    console.log("[pbx-agent] Shutting down...");
    reconciler.stop();
    ami.stop();
    await fastify.close();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((err) => {
  console.error("[pbx-agent] Fatal error:", err);
  process.exit(1);
});
