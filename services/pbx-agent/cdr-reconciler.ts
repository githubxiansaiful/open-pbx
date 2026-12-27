import type { PrismaClient } from "@prisma/client";
import {
  classifyLinkedCall,
  type RawCdrLegInput,
} from "../../packages/contracts/pbx.ts";

interface DbCdrRow {
  id: bigint;
  uniqueid: string;
  linkedid: string | null;
  src: string | null;
  dst: string | null;
  clid: string | null;
  dcontext: string | null;
  channel: string | null;
  dstchannel: string | null;
  lastapp: string | null;
  disposition: string | null;
  duration: number | null;
  billsec: number | null;
  call_start: Date | null;
  call_answer: Date | null;
  call_end: Date | null;
}

export interface ReconcileResult {
  processedCdrRows: number;
  reconciledSessions: number;
  lastRowId: bigint;
}

export class CdrCelReconciler {
  private readonly prisma: PrismaClient;
  private readonly companyId: string;
  private readonly instanceId: string;
  private inFlight: Promise<ReconcileResult> | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(prisma: PrismaClient, companyId: string, instanceId: string) {
    this.prisma = prisma;
    this.companyId = companyId;
    this.instanceId = instanceId;
  }

  start(intervalMs: number): void {
    void this.reconcile().catch((err) => {
      console.error("[pbx-agent/cdr] Initial reconciliation failed:", err);
    });
    this.timer = setInterval(() => {
      void this.reconcile().catch((err) => {
        console.error("[pbx-agent/cdr] Periodic reconciliation failed:", err);
      });
    }, intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async getCheckpoint() {
    const cp = await this.prisma.importCheckpoint.findUnique({
      where: {
        instanceId_source: {
          instanceId: this.instanceId,
          source: "asterisk_cdr",
        },
      },
    });
    if (!cp) return null;
    return {
      lastCdrRowId: cp.lastRowId.toString(),
      lastProcessedAt: cp.lastProcessedAt?.toISOString() ?? null,
      status: cp.status,
    };
  }

  async reconcile(fromRowIdOverride?: bigint): Promise<ReconcileResult> {
    if (this.inFlight && fromRowIdOverride === undefined) {
      return this.inFlight;
    }

    const work = this.runPass(fromRowIdOverride).finally(() => {
      this.inFlight = null;
    });
    if (fromRowIdOverride === undefined) {
      this.inFlight = work;
    }
    return work;
  }

  private async runPass(fromRowIdOverride?: bigint): Promise<ReconcileResult> {
    const checkpoint = await this.prisma.importCheckpoint.upsert({
      where: {
        instanceId_source: {
          instanceId: this.instanceId,
          source: "asterisk_cdr",
        },
      },
      update: {},
      create: {
        companyId: this.companyId,
        instanceId: this.instanceId,
        source: "asterisk_cdr",
        lastRowId: BigInt(0),
        status: "ok",
      },
    });

    const cursorId = fromRowIdOverride ?? checkpoint.lastRowId;

    try {
      const newRows = await this.prisma.$queryRaw<DbCdrRow[]>`
        SELECT id, uniqueid, linkedid, src, dst, clid, dcontext, channel, dstchannel,
               lastapp, disposition, duration, billsec, call_start, call_answer, call_end
        FROM telephony.asterisk_cdr
        WHERE id > ${cursorId}
        ORDER BY id ASC
        LIMIT 200
      `;

      if (newRows.length === 0) {
        return {
          processedCdrRows: 0,
          reconciledSessions: 0,
          lastRowId: checkpoint.lastRowId,
        };
      }

      const maxId = newRows[newRows.length - 1].id;
      const linkedIds = Array.from(
        new Set(newRows.map((r) => (r.linkedid && r.linkedid.trim() ? r.linkedid.trim() : r.uniqueid))),
      );

      let reconciledSessions = 0;

      for (const linkedId of linkedIds) {
        // Fetch ALL CDR rows belonging to this linkedId so multi-leg updates stay canonical
        const allLegsRaw = await this.prisma.$queryRaw<DbCdrRow[]>`
          SELECT id, uniqueid, linkedid, src, dst, clid, dcontext, channel, dstchannel,
                 lastapp, disposition, duration, billsec, call_start, call_answer, call_end
          FROM telephony.asterisk_cdr
          WHERE COALESCE(NULLIF(linkedid, ''), uniqueid) = ${linkedId}
          ORDER BY id ASC
        `;

        if (allLegsRaw.length === 0) continue;

        const celRows = await this.prisma.$queryRaw<Array<{ eventtype: string }>>`
          SELECT eventtype
          FROM telephony.asterisk_cel
          WHERE COALESCE(NULLIF(linkedid, ''), uniqueid) = ${linkedId}
        `;

        const legs: RawCdrLegInput[] = allLegsRaw.map((r) => ({
          id: r.id,
          uniqueid: r.uniqueid,
          linkedid: linkedId,
          src: r.src ?? "",
          dst: r.dst ?? "",
          clid: r.clid,
          dcontext: r.dcontext,
          channel: r.channel ?? "unknown",
          dstchannel: r.dstchannel,
          lastapp: r.lastapp,
          disposition: r.disposition ?? "FAILED",
          duration: r.duration ?? 0,
          billsec: r.billsec ?? 0,
          call_start: r.call_start ?? new Date(),
          call_answer: r.call_answer,
          call_end: r.call_end,
        }));

        const classified = classifyLinkedCall(
          legs,
          celRows.map((c) => c.eventtype),
        );

        await this.prisma.$transaction(async (tx) => {
          const session = await tx.callSession.upsert({
            where: {
              instanceId_linkedId: {
                instanceId: this.instanceId,
                linkedId,
              },
            },
            update: {
              direction: classified.direction,
              disposition: classified.disposition,
              callerNumber: classified.callerNumber,
              callerName: classified.callerName,
              calleeNumber: classified.calleeNumber,
              startedAt: classified.startedAt,
              answeredAt: classified.answeredAt,
              endedAt: classified.endedAt,
              durationSeconds: classified.durationSeconds,
              billableSeconds: classified.billableSeconds,
              legCount: legs.length,
              sourceMetadata: {
                celEventCount: celRows.length,
                reconciledFrom: "asterisk_odbc",
              },
            },
            create: {
              companyId: this.companyId,
              instanceId: this.instanceId,
              linkedId,
              direction: classified.direction,
              disposition: classified.disposition,
              callerNumber: classified.callerNumber,
              callerName: classified.callerName,
              calleeNumber: classified.calleeNumber,
              startedAt: classified.startedAt,
              answeredAt: classified.answeredAt,
              endedAt: classified.endedAt,
              durationSeconds: classified.durationSeconds,
              billableSeconds: classified.billableSeconds,
              legCount: legs.length,
              sourceMetadata: {
                celEventCount: celRows.length,
                reconciledFrom: "asterisk_odbc",
              },
            },
          });

          for (const leg of legs) {
            await tx.callLeg.upsert({
              where: {
                instanceId_cdrRowId: {
                  instanceId: this.instanceId,
                  cdrRowId: leg.id,
                },
              },
              update: {
                callSessionId: session.id,
                dstChannel: leg.dstchannel,
                lastApp: leg.lastapp,
                rawDisposition: leg.disposition,
                answeredAt: leg.call_answer,
                endedAt: leg.call_end,
                durationSeconds: leg.duration,
                billableSeconds: leg.billsec,
              },
              create: {
                callSessionId: session.id,
                companyId: this.companyId,
                instanceId: this.instanceId,
                cdrRowId: leg.id,
                uniqueId: leg.uniqueid,
                channel: leg.channel,
                dstChannel: leg.dstchannel,
                src: leg.src,
                dst: leg.dst,
                dcontext: leg.dcontext,
                lastApp: leg.lastapp,
                rawDisposition: leg.disposition,
                startedAt: leg.call_start,
                answeredAt: leg.call_answer,
                endedAt: leg.call_end,
                durationSeconds: leg.duration,
                billableSeconds: leg.billsec,
              },
            });
          }
        });

        reconciledSessions++;
      }

      const nextRowId = maxId > checkpoint.lastRowId ? maxId : checkpoint.lastRowId;
      await this.prisma.importCheckpoint.update({
        where: { id: checkpoint.id },
        data: {
          lastRowId: nextRowId,
          lastProcessedAt: new Date(),
          status: "ok",
          lastError: null,
        },
      });

      return {
        processedCdrRows: newRows.length,
        reconciledSessions,
        lastRowId: nextRowId,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.prisma.importCheckpoint
        .update({
          where: { id: checkpoint.id },
          data: {
            status: "error",
            lastError: message.slice(0, 500),
          },
        })
        .catch(() => {});
      throw err;
    }
  }
}
