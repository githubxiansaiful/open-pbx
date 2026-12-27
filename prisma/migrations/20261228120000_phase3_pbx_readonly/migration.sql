-- CreateEnum
CREATE TYPE "CallDirection" AS ENUM ('INTERNAL', 'INBOUND', 'OUTBOUND');

-- CreateEnum
CREATE TYPE "CallDisposition" AS ENUM ('ANSWERED', 'MISSED', 'ABANDONED', 'VOICEMAIL', 'FAILED', 'IN_PROGRESS');

-- CreateTable
CREATE TABLE "CallSession" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "instanceId" VARCHAR(64) NOT NULL,
    "linkedId" VARCHAR(150) NOT NULL,
    "direction" "CallDirection" NOT NULL DEFAULT 'INTERNAL',
    "disposition" "CallDisposition" NOT NULL DEFAULT 'FAILED',
    "callerNumber" VARCHAR(80) NOT NULL,
    "callerName" VARCHAR(120),
    "calleeNumber" VARCHAR(80) NOT NULL,
    "startedAt" TIMESTAMPTZ NOT NULL,
    "answeredAt" TIMESTAMPTZ,
    "endedAt" TIMESTAMPTZ,
    "durationSeconds" INTEGER NOT NULL DEFAULT 0,
    "billableSeconds" INTEGER NOT NULL DEFAULT 0,
    "legCount" INTEGER NOT NULL DEFAULT 1,
    "sourceMetadata" JSONB,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "CallSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CallLeg" (
    "id" UUID NOT NULL,
    "callSessionId" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "instanceId" VARCHAR(64) NOT NULL,
    "cdrRowId" BIGINT,
    "uniqueId" VARCHAR(150) NOT NULL,
    "channel" VARCHAR(128) NOT NULL,
    "dstChannel" VARCHAR(128),
    "src" VARCHAR(80) NOT NULL,
    "dst" VARCHAR(80) NOT NULL,
    "dcontext" VARCHAR(80),
    "lastApp" VARCHAR(80),
    "rawDisposition" VARCHAR(45) NOT NULL,
    "startedAt" TIMESTAMPTZ NOT NULL,
    "answeredAt" TIMESTAMPTZ,
    "endedAt" TIMESTAMPTZ,
    "durationSeconds" INTEGER NOT NULL DEFAULT 0,
    "billableSeconds" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CallLeg_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportCheckpoint" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "instanceId" VARCHAR(64) NOT NULL,
    "source" VARCHAR(40) NOT NULL,
    "lastRowId" BIGINT NOT NULL DEFAULT 0,
    "lastProcessedAt" TIMESTAMPTZ,
    "status" VARCHAR(32) NOT NULL DEFAULT 'ok',
    "lastError" TEXT,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "ImportCheckpoint_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CallSession_instanceId_linkedId_key" ON "CallSession"("instanceId", "linkedId");

-- CreateIndex
CREATE INDEX "CallSession_companyId_startedAt_idx" ON "CallSession"("companyId", "startedAt" DESC);

-- CreateIndex
CREATE INDEX "CallSession_companyId_disposition_startedAt_idx" ON "CallSession"("companyId", "disposition", "startedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "CallLeg_instanceId_cdrRowId_key" ON "CallLeg"("instanceId", "cdrRowId");

-- CreateIndex
CREATE INDEX "CallLeg_callSessionId_idx" ON "CallLeg"("callSessionId");

-- CreateIndex
CREATE INDEX "CallLeg_companyId_startedAt_idx" ON "CallLeg"("companyId", "startedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "ImportCheckpoint_instanceId_source_key" ON "ImportCheckpoint"("instanceId", "source");

-- AddForeignKey
ALTER TABLE "CallSession" ADD CONSTRAINT "CallSession_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CallLeg" ADD CONSTRAINT "CallLeg_callSessionId_fkey" FOREIGN KEY ("callSessionId") REFERENCES "CallSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CallLeg" ADD CONSTRAINT "CallLeg_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportCheckpoint" ADD CONSTRAINT "ImportCheckpoint_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
