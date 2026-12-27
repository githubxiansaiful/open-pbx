import "server-only";
import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import {
  generateOpaqueMediaId,
  parseAsteriskVoicemailTxt,
  parseHttpRangeHeader,
  parseRecordingFileName,
  readWavDurationSeconds,
} from "@/lib/media-utils";
import { writeAuditLog } from "@/server/audit";

const SAFE_MAILBOX_RE = /^[1-9]\d{2,5}$/;
const SAFE_FOLDER_RE = /^(INBOX|Old)$/;
const SAFE_MSG_NUM_RE = /^msg\d{4,6}$/;
const SAFE_REC_FILE_RE = /^[A-Za-z0-9._-]{4,180}\.wav$/i;

export function getVoicemailSpoolDir(): string {
  const dir = path.resolve(
    /*turbopackIgnore: true*/ process.cwd(),
    (process.env.ASTERISK_VOICEMAIL_DIR ?? "./storage/asterisk-voicemail").trim(),
  );
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getMonitorSpoolDir(): string {
  const dir = path.resolve(
    /*turbopackIgnore: true*/ process.cwd(),
    (process.env.ASTERISK_MONITOR_DIR ?? "./storage/asterisk-monitor").trim(),
  );
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function resolveSafeVoicemailPath(
  mailbox: string,
  folder: string,
  spoolMsgNum: string,
  ext: "wav" | "WAV" | "txt",
): string {
  if (!SAFE_MAILBOX_RE.test(mailbox) || !SAFE_FOLDER_RE.test(folder) || !SAFE_MSG_NUM_RE.test(spoolMsgNum)) {
    throw new Error("Invalid voicemail storage coordinates.");
  }
  const root = getVoicemailSpoolDir();
  const resolved = path.resolve(
    /*turbopackIgnore: true*/ root,
    "default",
    mailbox,
    folder,
    `${spoolMsgNum}.${ext}`,
  );
  if (!resolved.startsWith(root + path.sep)) {
    throw new Error("Voicemail path traversal blocked.");
  }
  return resolved;
}

export function resolveSafeRecordingPath(fileName: string): string {
  if (!SAFE_REC_FILE_RE.test(fileName) || fileName.includes("..")) {
    throw new Error("Invalid recording storage filename.");
  }
  const root = getMonitorSpoolDir();
  const resolved = path.resolve(/*turbopackIgnore: true*/ root, fileName);
  if (!resolved.startsWith(root + path.sep)) {
    throw new Error("Recording path traversal blocked.");
  }
  return resolved;
}

/**
 * Streams a validated local WAV file with strict RFC 9110 HTTP Range support (200 OK / 206 Partial Content / 416).
 */
export function buildProtectedRangeAudioResponse(
  filePath: string,
  rangeHeader: string | null,
  downloadName: string,
): NextResponse {
  if (!fs.existsSync(filePath)) {
    return NextResponse.json(
      { ok: false, error: { code: "NOT_FOUND", message: "Media file not found on storage." } },
      { status: 404 },
    );
  }

  const stat = fs.statSync(filePath);
  const totalBytes = stat.size;
  const parsedRange = parseHttpRangeHeader(rangeHeader, totalBytes);

  if (parsedRange === "UNSATISFIABLE") {
    return new NextResponse(null, {
      status: 416,
      headers: {
        "Content-Range": `bytes */${totalBytes}`,
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, no-store",
      },
    });
  }

  const baseHeaders: Record<string, string> = {
    "Content-Type": "audio/wav",
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": `inline; filename="${downloadName}"`,
  };

  if (parsedRange) {
    const fd = fs.openSync(filePath, "r");
    try {
      const chunk = Buffer.alloc(parsedRange.chunkLength);
      fs.readSync(fd, chunk, 0, parsedRange.chunkLength, parsedRange.start);
      return new NextResponse(chunk, {
        status: 206,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes ${parsedRange.start}-${parsedRange.end}/${totalBytes}`,
          "Content-Length": String(parsedRange.chunkLength),
        },
      });
    } finally {
      fs.closeSync(fd);
    }
  }

  const fullBytes = fs.readFileSync(filePath);
  return new NextResponse(fullBytes, {
    status: 200,
    headers: {
      ...baseHeaders,
      "Content-Length": String(totalBytes),
    },
  });
}

/**
 * Idempotently syncs Asterisk voicemail spool metadata into PostgreSQL VoicemailMessage rows.
 */
export async function syncVoicemailsFromSpool(
  companyId: string,
  instanceId = (process.env.PBX_INSTANCE_ID ?? "gta-pbx-lab").trim(),
): Promise<{ synced: number }> {
  const defaultRoot = path.join(getVoicemailSpoolDir(), "default");
  if (!fs.existsSync(defaultRoot)) return { synced: 0 };

  let synced = 0;
  const mailboxes = fs
    .readdirSync(defaultRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && SAFE_MAILBOX_RE.test(d.name))
    .map((d) => d.name);

  for (const mailbox of mailboxes) {
    for (const folder of ["INBOX", "Old"] as const) {
      const folderDir = path.join(defaultRoot, mailbox, folder);
      if (!fs.existsSync(folderDir)) continue;

      const files = fs.readdirSync(folderDir);
      const txtFiles = files.filter((f) => /^msg\d{4,6}\.txt$/.test(f));

      for (const txtFile of txtFiles) {
        const msgNum = txtFile.replace(/\.txt$/, "");
        const wavPath = path.join(folderDir, `${msgNum}.wav`);
        if (!fs.existsSync(wavPath)) continue;

        const txtRaw = fs.readFileSync(path.join(folderDir, txtFile), "utf8");
        const meta = parseAsteriskVoicemailTxt(txtRaw, mailbox, msgNum);
        const wavStat = fs.statSync(wavPath);

        let duration = meta.durationSeconds;
        if (duration === 0 && wavStat.size >= 44) {
          const headerBuf = fs.readFileSync(wavPath);
          duration = readWavDurationSeconds(headerBuf);
        }

        await prisma.voicemailMessage.upsert({
          where: {
            instanceId_mailbox_asteriskMsgId: {
              instanceId,
              mailbox: meta.mailbox,
              asteriskMsgId: meta.asteriskMsgId,
            },
          },
          create: {
            companyId,
            instanceId,
            storageId: generateOpaqueMediaId("vm"),
            mailbox: meta.mailbox,
            folder,
            spoolMsgNum: msgNum,
            asteriskMsgId: meta.asteriskMsgId,
            callerIdRaw: meta.callerIdRaw,
            callerNumber: meta.callerNumber,
            callerName: meta.callerName,
            durationSeconds: duration,
            fileSizeBytes: wavStat.size,
            mimeType: "audio/wav",
            isListened: folder === "Old",
            recordedAt: new Date(meta.origTimeEpoch * 1000),
          },
          update: {
            folder,
            spoolMsgNum: msgNum,
            durationSeconds: duration,
            fileSizeBytes: wavStat.size,
          },
        });
        synced++;
      }
    }
  }

  return { synced };
}

/**
 * Idempotently syncs Asterisk MixMonitor WAV files into PostgreSQL Recording rows.
 */
export async function syncRecordingsFromSpool(
  companyId: string,
  instanceId = (process.env.PBX_INSTANCE_ID ?? "gta-pbx-lab").trim(),
): Promise<{ synced: number }> {
  const monitorDir = getMonitorSpoolDir();
  if (!fs.existsSync(monitorDir)) return { synced: 0 };

  const company = await prisma.company.findUnique({
    where: { id: companyId },
    select: { retentionDays: true, recordingConsentRequired: true },
  });
  const retentionDays = company?.retentionDays ?? 90;

  let synced = 0;
  const wavFiles = fs
    .readdirSync(monitorDir)
    .filter((f) => SAFE_REC_FILE_RE.test(f));

  for (const fileName of wavFiles) {
    const filePath = resolveSafeRecordingPath(fileName);
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 44) continue;

    const existing = await prisma.recording.findUnique({
      where: { instanceId_fileName: { instanceId, fileName } },
      select: { id: true, deletedAt: true },
    });
    if (existing?.deletedAt) continue;

    const parsed = parseRecordingFileName(fileName, stat.mtime);
    const durationSeconds = readWavDurationSeconds(fs.readFileSync(filePath));

    let callSessionId: string | null = null;
    let direction: "INTERNAL" | "INBOUND" | "OUTBOUND" = "INTERNAL";
    if (parsed.linkedId) {
      const session = await prisma.callSession.findFirst({
        where: { companyId, instanceId, linkedId: parsed.linkedId },
        select: { id: true, direction: true },
      });
      if (session) {
        callSessionId = session.id;
        direction = session.direction;
      }
    }

    const expiresAt = new Date(parsed.recordedAt.getTime() + retentionDays * 86_400_000);

    await prisma.recording.upsert({
      where: { instanceId_fileName: { instanceId, fileName } },
      create: {
        companyId,
        instanceId,
        callSessionId,
        linkedId: parsed.linkedId,
        storageId: generateOpaqueMediaId("rec"),
        fileName,
        direction,
        callerNumber: parsed.callerNumber,
        calleeNumber: parsed.calleeNumber,
        consentAnnounced: Boolean(company?.recordingConsentRequired),
        durationSeconds,
        fileSizeBytes: stat.size,
        mimeType: "audio/wav",
        recordedAt: parsed.recordedAt,
        expiresAt,
      },
      update: {
        callSessionId: callSessionId ?? undefined,
        durationSeconds,
        fileSizeBytes: stat.size,
      },
    });
    synced++;
  }

  return { synced };
}

/**
 * Deletes a voicemail's spool files (.wav, .WAV, .txt) safely.
 */
export function removeVoicemailSpoolFiles(vm: {
  mailbox: string;
  folder: string;
  spoolMsgNum: string;
}): number {
  let reclaimed = 0;
  for (const ext of ["wav", "WAV", "txt"] as const) {
    try {
      const p = resolveSafeVoicemailPath(vm.mailbox, vm.folder, vm.spoolMsgNum, ext);
      if (fs.existsSync(p)) {
        reclaimed += fs.statSync(p).size;
        fs.rmSync(p, { force: true });
      }
    } catch {
      // ignore missing sidecar files
    }
  }
  return reclaimed;
}

/**
 * Executes a DRY_RUN or live EXECUTE retention policy pass across recordings and voicemails.
 */
export async function runRetentionPolicy(params: {
  companyId: string;
  actorUserId: string | null;
  actorEmail: string | null;
  mode: "DRY_RUN" | "EXECUTE";
  retentionDaysOverride?: number;
  correlationId: string;
  ipAddress: string | null;
}) {
  const company = await prisma.company.findUniqueOrThrow({
    where: { id: params.companyId },
    select: { retentionDays: true },
  });

  const retentionDays = params.retentionDaysOverride ?? company.retentionDays;
  const now = new Date();
  const cutoffAt = new Date(now.getTime() - retentionDays * 86_400_000);

  const [expiredRecordings, expiredVoicemails] = await Promise.all([
    prisma.recording.findMany({
      where: {
        companyId: params.companyId,
        deletedAt: null,
        recordedAt: { lt: cutoffAt },
      },
      orderBy: { recordedAt: "asc" },
    }),
    prisma.voicemailMessage.findMany({
      where: {
        companyId: params.companyId,
        deletedAt: null,
        recordedAt: { lt: cutoffAt },
      },
      orderBy: { recordedAt: "asc" },
    }),
  ]);

  let recordingsDeleted = 0;
  let voicemailsDeleted = 0;
  let bytesReclaimed = BigInt(0);

  if (params.mode === "EXECUTE") {
    for (const rec of expiredRecordings) {
      try {
        const p = resolveSafeRecordingPath(rec.fileName);
        if (fs.existsSync(p)) {
          bytesReclaimed += BigInt(fs.statSync(p).size);
          fs.rmSync(p, { force: true });
        }
      } catch {
        // file may already be gone
      }
      await prisma.recording.update({
        where: { id: rec.id },
        data: { deletedAt: now },
      });
      recordingsDeleted++;
    }

    for (const vm of expiredVoicemails) {
      bytesReclaimed += BigInt(removeVoicemailSpoolFiles(vm));
      await prisma.voicemailMessage.update({
        where: { id: vm.id },
        data: { deletedAt: now },
      });
      voicemailsDeleted++;
    }
  } else {
    for (const rec of expiredRecordings) {
      bytesReclaimed += BigInt(rec.fileSizeBytes);
    }
    for (const vm of expiredVoicemails) {
      bytesReclaimed += BigInt(vm.fileSizeBytes);
    }
  }

  const details = {
    recordingStorageIds: expiredRecordings.map((r) => r.storageId),
    voicemailStorageIds: expiredVoicemails.map((v) => v.storageId),
  };

  const run = await prisma.retentionJobRun.create({
    data: {
      companyId: params.companyId,
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      mode: params.mode,
      retentionDays,
      cutoffAt,
      recordingsMatched: expiredRecordings.length,
      recordingsDeleted,
      voicemailsMatched: expiredVoicemails.length,
      voicemailsDeleted,
      bytesReclaimed,
      detailsJson: details as Prisma.InputJsonValue,
    },
  });

  await writeAuditLog({
    companyId: params.companyId,
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    action: params.mode === "DRY_RUN" ? "retention.dry_run" : "retention.execute",
    targetType: "RetentionJobRun",
    targetId: run.id,
    result: "SUCCESS",
    correlationId: params.correlationId,
    ipAddress: params.ipAddress,
    metadata: {
      mode: params.mode,
      retentionDays,
      cutoffAt: cutoffAt.toISOString(),
      recordingsMatched: run.recordingsMatched,
      recordingsDeleted: run.recordingsDeleted,
      voicemailsMatched: run.voicemailsMatched,
      voicemailsDeleted: run.voicemailsDeleted,
      bytesReclaimed: run.bytesReclaimed.toString(),
    },
  });

  return {
    id: run.id,
    mode: run.mode,
    retentionDays: run.retentionDays,
    cutoffAt: run.cutoffAt.toISOString(),
    recordingsMatched: run.recordingsMatched,
    recordingsDeleted: run.recordingsDeleted,
    voicemailsMatched: run.voicemailsMatched,
    voicemailsDeleted: run.voicemailsDeleted,
    bytesReclaimed: Number(run.bytesReclaimed),
    createdAt: run.createdAt.toISOString(),
  };
}
