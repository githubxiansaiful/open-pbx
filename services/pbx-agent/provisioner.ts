import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import type { Prisma, PrismaClient } from "@prisma/client";
import { decryptSecret } from "../../lib/crypto.ts";
import {
  validateAndGenerateExtensionConfig,
  type GeneratedAsteriskBundle,
  type ManagedAsteriskFile,
  type ProvisionableAudioAsset,
  type ProvisionableExtension,
  type ProvisionableFraudPolicy,
  type ProvisionableInboundRoute,
  type ProvisionableIvrMenu,
  type ProvisionableOutboundRoute,
  type ProvisionableQueue,
  type ProvisionableRecordingPolicy,
  type ProvisionableRingGroup,
  type ProvisionableSchedule,
  type ProvisionableTrunk,
} from "../../lib/pbx-config-generator.ts";

const MANAGED_FILES: readonly ManagedAsteriskFile[] = [
  "pjsip_endpoints.conf",
  "extensions_internal.conf",
  "voicemail_boxes.conf",
  "pjsip_trunks.conf",
  "extensions_inbound.conf",
  "extensions_outbound.conf",
  "extensions_ivr.conf",
  "extensions_ringgroups.conf",
  "queues_generated.conf",
  "extensions_queues.conf",
  "extensions_schedules.conf",
] as const;

const RELOAD_MODULES = [
  "res_pjsip.so",
  "pbx_config.so",
  "app_voicemail.so",
  "app_queue.so",
] as const;

type AmiBlock = Record<string, string>;

function parseBlock(raw: string): AmiBlock {
  const out: AmiBlock = {};
  for (const line of raw.split("\r\n")) {
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const k = line.slice(0, idx).trim();
    const v = line.slice(idx + 1).trim();
    if (!(k in out)) out[k] = v;
  }
  return out;
}

class ProvisionAmiSession {
  private socket: net.Socket | null = null;
  private buffer = "";
  private bannerSeen = false;
  private blocks: AmiBlock[] = [];
  private waiters: Array<{
    pred: (b: AmiBlock) => boolean;
    resolve: (b: AmiBlock) => void;
    reject: (e: Error) => void;
    timer: NodeJS.Timeout;
  }> = [];
  private seq = 1;

  private readonly host: string;
  private readonly port: number;
  private readonly username: string;
  private readonly secret: string;

  constructor(host: string, port: number, username: string, secret: string) {
    this.host = host;
    this.port = port;
    this.username = username;
    this.secret = secret;
  }

  async connect(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      this.socket = socket;
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error("Provisioning AMI connection timed out."));
      }, 5000);

      socket.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });

      socket.on("data", (chunk) => {
        this.buffer += chunk.toString("utf8");
        if (!this.bannerSeen && this.buffer.includes("\r\n")) {
          const line = this.buffer.slice(0, this.buffer.indexOf("\r\n")).trim();
          this.buffer = this.buffer.slice(this.buffer.indexOf("\r\n") + 2);
          this.bannerSeen = true;
          clearTimeout(timer);
          if (!line.startsWith("Asterisk Call Manager/")) {
            socket.destroy();
            reject(new Error(`Unexpected AMI banner: ${line}`));
            return;
          }
          resolve();
        }

        while (this.buffer.includes("\r\n\r\n")) {
          const raw = this.buffer.slice(0, this.buffer.indexOf("\r\n\r\n"));
          this.buffer = this.buffer.slice(this.buffer.indexOf("\r\n\r\n") + 4);
          if (!raw.trim()) continue;
          const block = parseBlock(raw);
          let matched = false;
          for (let i = 0; i < this.waiters.length; i++) {
            if (this.waiters[i].pred(block)) {
              const w = this.waiters.splice(i, 1)[0];
              clearTimeout(w.timer);
              w.resolve(block);
              matched = true;
              break;
            }
          }
          if (!matched) this.blocks.push(block);
        }
      });
    });

    const loginId = this.send({
      Action: "Login",
      Username: this.username,
      Secret: this.secret,
      Events: "off",
    });
    const res = await this.waitFor((b) => b.ActionID === loginId && Boolean(b.Response), 5000);
    if (res.Response !== "Success") {
      throw new Error(`Provisioning AMI login rejected: ${res.Message ?? "unknown"}`);
    }
  }

  private send(fields: Record<string, string>): string {
    const actionId = `prov-${this.seq++}`;
    const lines = Object.entries({ ...fields, ActionID: actionId }).map(
      ([k, v]) => `${k}: ${v}`,
    );
    this.socket!.write(`${lines.join("\r\n")}\r\n\r\n`);
    return actionId;
  }

  private waitFor(pred: (b: AmiBlock) => boolean, ms: number): Promise<AmiBlock> {
    const idx = this.blocks.findIndex(pred);
    if (idx !== -1) return Promise.resolve(this.blocks.splice(idx, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Provisioning AMI response timed out.")), ms);
      this.waiters.push({ pred, resolve, reject, timer });
    });
  }

  async reloadModule(moduleName: string): Promise<void> {
    const id = this.send({ Action: "Reload", Module: moduleName });
    const res = await this.waitFor((b) => b.ActionID === id && Boolean(b.Response), 8000);
    if (res.Response !== "Success") {
      throw new Error(`AMI Reload failed for ${moduleName}: ${res.Message ?? "unknown error"}`);
    }
  }

  async listPjsipEndpoints(): Promise<string[]> {
    const id = this.send({ Action: "PJSIPShowEndpoints" });
    const res = await this.waitFor((b) => b.ActionID === id && Boolean(b.Response), 6000);
    if (res.Response !== "Success") {
      throw new Error(`PJSIPShowEndpoints failed: ${res.Message ?? "unknown"}`);
    }

    const found: string[] = [];
    while (true) {
      const ev = await this.waitFor((b) => b.ActionID === id && Boolean(b.Event), 6000);
      if (ev.Event === "EndpointList" && ev.ObjectName) {
        found.push(ev.ObjectName);
      } else if (ev.Event === "EndpointListComplete") {
        break;
      }
    }
    return found.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }

  close(): void {
    if (this.socket) {
      try {
        this.socket.write("Action: Logoff\r\n\r\n");
      } catch {
        // ignore
      }
      this.socket.destroy();
      this.socket = null;
    }
  }
}

export class ExtensionProvisioner {
  private locked = false;
  private readonly prisma: PrismaClient;
  private readonly companyId: string;
  private readonly instanceId: string;
  private readonly generatedDir: string;
  private readonly externalIp: string;
  private readonly amiHost: string;
  private readonly amiPort: number;
  private readonly amiUsername: string;
  private readonly amiSecret: string;
  private readonly onAppliedOrRolledBack: (payload: Record<string, unknown>, correlationId: string) => void;

  constructor(
    prisma: PrismaClient,
    companyId: string,
    instanceId: string,
    generatedDir: string,
    externalIp: string,
    amiHost: string,
    amiPort: number,
    amiUsername: string,
    amiSecret: string,
    onAppliedOrRolledBack: (payload: Record<string, unknown>, correlationId: string) => void,
  ) {
    this.prisma = prisma;
    this.companyId = companyId;
    this.instanceId = instanceId;
    this.generatedDir = generatedDir;
    this.externalIp = externalIp;
    this.amiHost = amiHost;
    this.amiPort = amiPort;
    this.amiUsername = amiUsername;
    this.amiSecret = amiSecret;
    this.onAppliedOrRolledBack = onAppliedOrRolledBack;
  }

  private async loadDesiredState(): Promise<{
    provisionable: ProvisionableExtension[];
    trunks: ProvisionableTrunk[];
    inboundRoutes: ProvisionableInboundRoute[];
    outboundRoutes: ProvisionableOutboundRoute[];
    audioAssets: ProvisionableAudioAsset[];
    ivrMenus: ProvisionableIvrMenu[];
    ringGroups: ProvisionableRingGroup[];
    queues: ProvisionableQueue[];
    schedules: ProvisionableSchedule[];
    recordingPolicy: ProvisionableRecordingPolicy;
    fraudPolicy: ProvisionableFraudPolicy;
    sanitizedSnapshot: Array<Record<string, unknown>>;
  }> {
    const [
      companyRow,
      rows,
      trunkRows,
      inboundRows,
      outboundRows,
      audioRows,
      ivrRows,
      rgRows,
      queueRows,
      scheduleRows,
    ] = await Promise.all([
      this.prisma.company.findUnique({
        where: { id: this.companyId },
        select: {
          recordingEnabled: true,
          recordingConsentRequired: true,
          recordingAnnouncementPrompt: true,
          maxConcurrentOutbound: true,
          blockInternationalDefault: true,
        },
      }),
      this.prisma.extension.findMany({
        where: { companyId: this.companyId, instanceId: this.instanceId },
        orderBy: { number: "asc" },
      }),
      this.prisma.trunk.findMany({
        where: { companyId: this.companyId, instanceId: this.instanceId },
        orderBy: { slug: "asc" },
      }),
      this.prisma.inboundRoute.findMany({
        where: { companyId: this.companyId, instanceId: this.instanceId },
        orderBy: [{ priority: "asc" }, { name: "asc" }],
      }),
      this.prisma.outboundRoute.findMany({
        where: { companyId: this.companyId, instanceId: this.instanceId },
        orderBy: [{ priority: "asc" }, { name: "asc" }],
      }),
      this.prisma.audioAsset.findMany({
        where: { companyId: this.companyId, instanceId: this.instanceId },
        orderBy: { storageKey: "asc" },
      }),
      this.prisma.ivrMenu.findMany({
        where: { companyId: this.companyId, instanceId: this.instanceId },
        include: { options: { orderBy: { digit: "asc" } } },
        orderBy: { slug: "asc" },
      }),
      this.prisma.ringGroup.findMany({
        where: { companyId: this.companyId, instanceId: this.instanceId },
        include: { members: { orderBy: { position: "asc" } } },
        orderBy: { slug: "asc" },
      }),
      this.prisma.queue.findMany({
        where: { companyId: this.companyId, instanceId: this.instanceId },
        include: { members: { orderBy: [{ penalty: "asc" }, { extensionNumber: "asc" }] } },
        orderBy: { slug: "asc" },
      }),
      this.prisma.businessSchedule.findMany({
        where: { companyId: this.companyId, instanceId: this.instanceId },
        include: {
          windows: { orderBy: [{ dayOfWeek: "asc" }, { startTime: "asc" }] },
          holidays: { orderBy: { date: "asc" } },
        },
        orderBy: { slug: "asc" },
      }),
    ]);

    const provisionable: ProvisionableExtension[] = rows.map((row) => ({
      number: row.number,
      displayName: row.displayName,
      callerIdName: row.callerIdName,
      callerIdNumber: row.callerIdNumber,
      sipUsername: row.sipUsername,
      sipSecret: decryptSecret(row.sipSecretEncrypted),
      voicemailEnabled: row.voicemailEnabled,
      voicemailPin: row.voicemailPinEncrypted ? decryptSecret(row.voicemailPinEncrypted) : null,
      outboundPermission: row.outboundPermission,
      maxContacts: row.maxContacts,
      webrtcEnabled: row.webrtcEnabled,
      enabled: row.enabled,
    }));

    const trunks: ProvisionableTrunk[] = trunkRows.map((t) => ({
      id: t.id,
      name: t.name,
      slug: t.slug,
      providerType: t.providerType,
      host: t.host,
      port: t.port,
      transport: t.transport,
      username: t.username,
      secret: t.secretEncrypted ? decryptSecret(t.secretEncrypted) : null,
      fromDomain: t.fromDomain,
      outboundCallerId: t.outboundCallerId,
      callerIdPolicy: t.callerIdPolicy,
      matchIp: t.matchIp,
      maxChannels: t.maxChannels,
      enabled: t.enabled,
    }));

    const inboundRoutes: ProvisionableInboundRoute[] = inboundRows.map((r) => ({
      id: r.id,
      name: r.name,
      didPattern: r.didPattern,
      trunkId: r.trunkId,
      priority: r.priority,
      destinationType: r.destinationType,
      destinationValue: r.destinationValue,
      fallbackType: r.fallbackType,
      fallbackValue: r.fallbackValue,
      enabled: r.enabled,
    }));

    const outboundRoutes: ProvisionableOutboundRoute[] = outboundRows.map((r) => ({
      id: r.id,
      name: r.name,
      priority: r.priority,
      pattern: r.pattern,
      stripDigits: r.stripDigits,
      prependDigits: r.prependDigits,
      requiredPermission: r.requiredPermission,
      callerIdOverride: r.callerIdOverride,
      primaryTrunkId: r.primaryTrunkId,
      secondaryTrunkId: r.secondaryTrunkId,
      enabled: r.enabled,
    }));

    const audioAssets: ProvisionableAudioAsset[] = audioRows.map((a) => ({
      id: a.id,
      name: a.name,
      storageKey: a.storageKey,
    }));

    const ivrMenus: ProvisionableIvrMenu[] = ivrRows.map((i) => ({
      id: i.id,
      name: i.name,
      slug: i.slug,
      greetingAssetId: i.greetingAssetId,
      builtInPrompt: i.builtInPrompt,
      timeoutSeconds: i.timeoutSeconds,
      maxRetries: i.maxRetries,
      invalidDestType: i.invalidDestType,
      invalidDestValue: i.invalidDestValue,
      timeoutDestType: i.timeoutDestType,
      timeoutDestValue: i.timeoutDestValue,
      options: i.options.map((o) => ({
        digit: o.digit,
        label: o.label,
        destinationType: o.destinationType,
        destinationValue: o.destinationValue,
      })),
      enabled: i.enabled,
    }));

    const ringGroups: ProvisionableRingGroup[] = rgRows.map((rg) => ({
      id: rg.id,
      name: rg.name,
      slug: rg.slug,
      strategy: rg.strategy,
      ringTimeoutSeconds: rg.ringTimeoutSeconds,
      members: rg.members.map((m) => m.extensionNumber),
      fallbackType: rg.fallbackType,
      fallbackValue: rg.fallbackValue,
      enabled: rg.enabled,
    }));

    const queues: ProvisionableQueue[] = queueRows.map((q) => ({
      id: q.id,
      name: q.name,
      slug: q.slug,
      strategy: q.strategy,
      timeoutSeconds: q.timeoutSeconds,
      maxWaitSeconds: q.maxWaitSeconds,
      maxCallers: q.maxCallers,
      wrapupTimeSeconds: q.wrapupTimeSeconds,
      joinEmpty: q.joinEmpty,
      members: q.members.map((m) => ({
        extensionNumber: m.extensionNumber,
        penalty: m.penalty,
        paused: m.paused,
      })),
      overflowType: q.overflowType,
      overflowValue: q.overflowValue,
      enabled: q.enabled,
    }));

    const schedules: ProvisionableSchedule[] = scheduleRows.map((s) => ({
      id: s.id,
      name: s.name,
      slug: s.slug,
      timezone: s.timezone,
      openDestType: s.openDestType,
      openDestValue: s.openDestValue,
      closedDestType: s.closedDestType,
      closedDestValue: s.closedDestValue,
      windows: s.windows.map((w) => ({
        dayOfWeek: w.dayOfWeek,
        startTime: w.startTime,
        endTime: w.endTime,
      })),
      holidays: s.holidays.map((h) => ({
        name: h.name,
        date: h.date,
        allDay: h.allDay,
        startTime: h.startTime,
        endTime: h.endTime,
      })),
      enabled: s.enabled,
    }));

    // Never include plaintext secrets in revision snapshot JSON
    const sanitizedSnapshot = rows.map((row) => ({
      id: row.id,
      number: row.number,
      displayName: row.displayName,
      callerIdName: row.callerIdName,
      callerIdNumber: row.callerIdNumber,
      sipUsername: row.sipUsername,
      secretVersion: row.secretVersion,
      voicemailEnabled: row.voicemailEnabled,
      outboundPermission: row.outboundPermission,
      maxContacts: row.maxContacts,
      enabled: row.enabled,
      version: row.version,
    }));

    const recordingPolicy: ProvisionableRecordingPolicy = {
      enabled: Boolean(companyRow?.recordingEnabled),
      consentRequired: companyRow?.recordingConsentRequired ?? true,
      announcementPrompt: companyRow?.recordingAnnouncementPrompt ?? null,
    };

    const fraudPolicy: ProvisionableFraudPolicy = {
      maxConcurrentOutbound: companyRow?.maxConcurrentOutbound ?? 5,
      blockInternationalDefault: companyRow?.blockInternationalDefault ?? true,
    };

    return {
      provisionable,
      trunks,
      inboundRoutes,
      outboundRoutes,
      audioAssets,
      ivrMenus,
      ringGroups,
      queues,
      schedules,
      recordingPolicy,
      fraudPolicy,
      sanitizedSnapshot,
    };
  }

  async validateDesiredState() {
    const state = await this.loadDesiredState();
    const result = validateAndGenerateExtensionConfig(state.provisionable, {
      externalIp: this.externalIp,
      trunks: state.trunks,
      inboundRoutes: state.inboundRoutes,
      outboundRoutes: state.outboundRoutes,
      audioAssets: state.audioAssets,
      ivrMenus: state.ivrMenus,
      ringGroups: state.ringGroups,
      queues: state.queues,
      schedules: state.schedules,
      recordingPolicy: state.recordingPolicy,
      fraudPolicy: state.fraudPolicy,
    });

    const latestApplied = await this.prisma.configRevision.findFirst({
      where: {
        companyId: this.companyId,
        instanceId: this.instanceId,
        status: "APPLIED",
      },
      orderBy: { revisionNumber: "desc" },
    });

    const desiredHash = result.bundle?.configHash ?? null;
    const appliedHash = latestApplied?.configHash ?? null;

    return {
      valid: result.valid,
      errors: result.errors,
      desiredHash,
      appliedHash,
      appliedRevisionNumber: latestApplied?.revisionNumber ?? null,
      hasPendingChanges: desiredHash !== null && desiredHash !== appliedHash,
      enabledExtensions: result.bundle?.enabledNumbers ?? [],
      enabledTrunks: result.bundle?.enabledTrunkEndpoints ?? [],
      manifest: result.bundle?.manifest ?? {},
      extensionCount: state.sanitizedSnapshot.length,
    };
  }

  private snapshotCurrentFiles(snapshotDir: string): void {
    fs.mkdirSync(snapshotDir, { recursive: true });
    for (const file of MANAGED_FILES) {
      const src = path.join(this.generatedDir, file);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(snapshotDir, file));
      }
    }
  }

  private atomicPublish(bundle: GeneratedAsteriskBundle, stageDir: string): void {
    fs.mkdirSync(stageDir, { recursive: true });
    for (const file of MANAGED_FILES) {
      const stagedPath = path.join(stageDir, file);
      fs.writeFileSync(stagedPath, bundle.files[file], { encoding: "utf8", mode: 0o600 });
    }
    for (const file of MANAGED_FILES) {
      const stagedPath = path.join(stageDir, file);
      const targetPath = path.join(this.generatedDir, file);
      fs.renameSync(stagedPath, targetPath);
    }
    fs.rmSync(stageDir, { recursive: true, force: true });
  }

  private restoreFromSnapshot(snapshotDir: string): void {
    for (const file of MANAGED_FILES) {
      const snapFile = path.join(snapshotDir, file);
      const targetPath = path.join(this.generatedDir, file);
      if (fs.existsSync(snapFile)) {
        fs.copyFileSync(snapFile, targetPath);
      } else {
        fs.writeFileSync(targetPath, `; Restored empty stub for ${file}\n`, { encoding: "utf8" });
      }
    }
  }

  private async reloadAndVerify(expectedEndpoints: readonly string[]): Promise<string[]> {
    const ami = new ProvisionAmiSession(
      this.amiHost,
      this.amiPort,
      this.amiUsername,
      this.amiSecret,
    );
    await ami.connect();
    try {
      for (const mod of RELOAD_MODULES) {
        await ami.reloadModule(mod);
      }
      const loaded = await ami.listPjsipEndpoints();
      const missing = expectedEndpoints.filter((ext) => !loaded.includes(ext));
      const unexpected = loaded.filter((ext) => !expectedEndpoints.includes(ext));
      if (missing.length > 0 || unexpected.length > 0) {
        throw new Error(
          `Post-reload verification mismatch (missing=[${missing.join(",")}], unexpected=[${unexpected.join(",")}])`,
        );
      }
      return loaded;
    } finally {
      ami.close();
    }
  }

  private async reloadOnly(): Promise<void> {
    const ami = new ProvisionAmiSession(
      this.amiHost,
      this.amiPort,
      this.amiUsername,
      this.amiSecret,
    );
    await ami.connect();
    try {
      for (const mod of RELOAD_MODULES) {
        await ami.reloadModule(mod);
      }
    } finally {
      ami.close();
    }
  }

  async applyDesiredState(params: {
    actorUserId: string | null;
    actorEmail: string | null;
    correlationId: string;
    activeCallsDuringReload: number;
    simulateFailure?: boolean;
  }) {
    if (this.locked) {
      const err = new Error("Another configuration apply or rollback is already in progress.");
      (err as Error & { statusCode?: number }).statusCode = 409;
      throw err;
    }

    this.locked = true;
    try {
      const state = await this.loadDesiredState();
      const { sanitizedSnapshot } = state;
      const validation = validateAndGenerateExtensionConfig(state.provisionable, {
        externalIp: this.externalIp,
        trunks: state.trunks,
        inboundRoutes: state.inboundRoutes,
        outboundRoutes: state.outboundRoutes,
        audioAssets: state.audioAssets,
        ivrMenus: state.ivrMenus,
        ringGroups: state.ringGroups,
        queues: state.queues,
        schedules: state.schedules,
        recordingPolicy: state.recordingPolicy,
        fraudPolicy: state.fraudPolicy,
      });

      if (!validation.valid || !validation.bundle) {
        const err = new Error(`Configuration validation failed: ${validation.errors.join("; ")}`);
        (err as Error & { statusCode?: number; validationErrors?: string[] }).statusCode = 400;
        (err as Error & { validationErrors?: string[] }).validationErrors = validation.errors;
        throw err;
      }

      const bundle = validation.bundle;

      const [latestRev, latestApplied] = await Promise.all([
        this.prisma.configRevision.findFirst({
          where: { companyId: this.companyId, instanceId: this.instanceId },
          orderBy: { revisionNumber: "desc" },
        }),
        this.prisma.configRevision.findFirst({
          where: { companyId: this.companyId, instanceId: this.instanceId, status: "APPLIED" },
          orderBy: { revisionNumber: "desc" },
        }),
      ]);

      const nextRevisionNumber = (latestRev?.revisionNumber ?? 0) + 1;

      const revision = await this.prisma.configRevision.create({
        data: {
          companyId: this.companyId,
          instanceId: this.instanceId,
          revisionNumber: nextRevisionNumber,
          configHash: bundle.configHash,
          status: "DRAFT",
          snapshotJson: sanitizedSnapshot as Prisma.InputJsonValue,
          generatedManifest: bundle.manifest as Prisma.InputJsonValue,
          createdByUserId: params.actorUserId,
          createdByEmail: params.actorEmail,
        },
      });

      const job = await this.prisma.configApplyJob.create({
        data: {
          companyId: this.companyId,
          instanceId: this.instanceId,
          revisionId: revision.id,
          previousRevisionId: latestApplied?.id ?? null,
          operation: "APPLY",
          status: "RUNNING",
          actorUserId: params.actorUserId,
          actorEmail: params.actorEmail,
          correlationId: params.correlationId,
          activeCallsDuringReload: params.activeCallsDuringReload,
        },
      });

      const snapshotDir = path.join(this.generatedDir, ".snapshots", `job-${job.id}`);
      const stageDir = path.join(this.generatedDir, `.staging-${job.id}`);

      this.snapshotCurrentFiles(snapshotDir);

      try {
        this.atomicPublish(bundle, stageDir);

        // Controlled failure injection for Phase 4 rollback gate verification (disabled in production)
        if (params.simulateFailure && process.env.NODE_ENV !== "production") {
          await this.reloadOnly();
          throw new Error("Injected apply verification failure (simulated for rollback verification).");
        }

        const expectedPjsip = [
          ...bundle.enabledNumbers,
          ...bundle.enabledWebrtcEndpoints,
          ...bundle.enabledTrunkEndpoints,
        ];
        const verifiedEndpoints = await this.reloadAndVerify(expectedPjsip);

        // Persist known-good snapshot keyed by revision number for future explicit rollbacks
        const revSnapshotDir = path.join(this.generatedDir, ".snapshots", `rev-${nextRevisionNumber}`);
        this.snapshotCurrentFiles(revSnapshotDir);

        const now = new Date();
        const [updatedRev, updatedJob] = await this.prisma.$transaction([
          this.prisma.configRevision.update({
            where: { id: revision.id },
            data: { status: "APPLIED", appliedAt: now },
          }),
          this.prisma.configApplyJob.update({
            where: { id: job.id },
            data: {
              status: "SUCCEEDED",
              finishedAt: now,
              reloadedModules: [...RELOAD_MODULES],
              verifiedEndpoints,
            },
          }),
        ]);

        this.onAppliedOrRolledBack(
          {
            operation: "APPLY",
            status: "SUCCEEDED",
            revisionNumber: updatedRev.revisionNumber,
            configHash: updatedRev.configHash,
            verifiedEndpoints,
          },
          params.correlationId,
        );

        return {
          ok: true,
          rolledBack: false,
          revision: updatedRev,
          job: updatedJob,
        };
      } catch (applyErr) {
        const failureReason = applyErr instanceof Error ? applyErr.message : String(applyErr);
        // Automatic rollback to previous known-good snapshot
        try {
          this.restoreFromSnapshot(snapshotDir);
          await this.reloadOnly();
        } catch (rbErr) {
          console.error("[pbx-agent/provisioner] CRITICAL rollback reload error:", rbErr);
        }

        const now = new Date();
        const [failedRev, rolledJob] = await this.prisma.$transaction([
          this.prisma.configRevision.update({
            where: { id: revision.id },
            data: { status: "FAILED" },
          }),
          this.prisma.configApplyJob.update({
            where: { id: job.id },
            data: {
              status: "ROLLED_BACK",
              finishedAt: now,
              failureReason,
            },
          }),
        ]);

        this.onAppliedOrRolledBack(
          {
            operation: "APPLY",
            status: "ROLLED_BACK",
            revisionNumber: failedRev.revisionNumber,
            failureReason,
          },
          params.correlationId,
        );

        return {
          ok: false,
          rolledBack: true,
          failureReason,
          revision: failedRev,
          job: rolledJob,
        };
      } finally {
        fs.rmSync(stageDir, { recursive: true, force: true });
      }
    } finally {
      this.locked = false;
    }
  }

  async rollbackToRevision(params: {
    targetRevisionId: string;
    actorUserId: string | null;
    actorEmail: string | null;
    correlationId: string;
    activeCallsDuringReload: number;
  }) {
    if (this.locked) {
      const err = new Error("Another configuration apply or rollback is already in progress.");
      (err as Error & { statusCode?: number }).statusCode = 409;
      throw err;
    }

    this.locked = true;
    try {
      const target = await this.prisma.configRevision.findFirst({
        where: {
          id: params.targetRevisionId,
          companyId: this.companyId,
          instanceId: this.instanceId,
        },
      });
      if (!target) {
        const err = new Error("Target configuration revision not found.");
        (err as Error & { statusCode?: number }).statusCode = 404;
        throw err;
      }

      const revSnapshotDir = path.join(
        this.generatedDir,
        ".snapshots",
        `rev-${target.revisionNumber}`,
      );
      if (!fs.existsSync(revSnapshotDir)) {
        const err = new Error(
          `Snapshot files for revision #${target.revisionNumber} are not available on disk.`,
        );
        (err as Error & { statusCode?: number }).statusCode = 409;
        throw err;
      }

      const latestApplied = await this.prisma.configRevision.findFirst({
        where: { companyId: this.companyId, instanceId: this.instanceId, status: "APPLIED" },
        orderBy: { revisionNumber: "desc" },
      });

      const job = await this.prisma.configApplyJob.create({
        data: {
          companyId: this.companyId,
          instanceId: this.instanceId,
          revisionId: target.id,
          previousRevisionId: latestApplied?.id ?? null,
          operation: "ROLLBACK",
          status: "RUNNING",
          actorUserId: params.actorUserId,
          actorEmail: params.actorEmail,
          correlationId: params.correlationId,
          activeCallsDuringReload: params.activeCallsDuringReload,
        },
      });

      const expectedSnapshot = Array.isArray(target.snapshotJson)
        ? (target.snapshotJson as Array<{ number?: string; enabled?: boolean }>)
            .filter((e) => e.enabled && e.number)
            .map((e) => e.number!)
        : [];

      try {
        this.restoreFromSnapshot(revSnapshotDir);
        const verifiedEndpoints =
          expectedSnapshot.length > 0
            ? await this.reloadAndVerify(expectedSnapshot)
            : (await this.reloadOnly(), []);

        const now = new Date();
        const updatedJob = await this.prisma.configApplyJob.update({
          where: { id: job.id },
          data: {
            status: "SUCCEEDED",
            finishedAt: now,
            reloadedModules: [...RELOAD_MODULES],
            verifiedEndpoints,
          },
        });

        if (latestApplied && latestApplied.id !== target.id) {
          await this.prisma.configRevision.update({
            where: { id: latestApplied.id },
            data: { status: "ROLLED_BACK" },
          });
        }
        await this.prisma.configRevision.update({
          where: { id: target.id },
          data: { status: "APPLIED", appliedAt: now },
        });

        this.onAppliedOrRolledBack(
          {
            operation: "ROLLBACK",
            status: "SUCCEEDED",
            revisionNumber: target.revisionNumber,
            verifiedEndpoints,
          },
          params.correlationId,
        );

        return { ok: true, revision: target, job: updatedJob };
      } catch (err) {
        const failureReason = err instanceof Error ? err.message : String(err);
        await this.prisma.configApplyJob.update({
          where: { id: job.id },
          data: {
            status: "FAILED",
            finishedAt: new Date(),
            failureReason,
          },
        });
        throw err;
      }
    } finally {
      this.locked = false;
    }
  }
}
