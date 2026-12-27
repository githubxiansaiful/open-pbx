-- CreateEnum
CREATE TYPE "OutboundPermission" AS ENUM ('INTERNAL_ONLY', 'LOCAL', 'NATIONAL', 'INTERNATIONAL');

-- CreateEnum
CREATE TYPE "ConfigRevisionStatus" AS ENUM ('DRAFT', 'APPLIED', 'ROLLED_BACK', 'FAILED');

-- CreateEnum
CREATE TYPE "ConfigApplyJobStatus" AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'ROLLED_BACK', 'FAILED');

-- CreateTable
CREATE TABLE "Extension" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "instanceId" VARCHAR(64) NOT NULL DEFAULT 'gta-pbx-lab',
    "number" VARCHAR(16) NOT NULL,
    "displayName" VARCHAR(80) NOT NULL,
    "callerIdName" VARCHAR(80) NOT NULL,
    "callerIdNumber" VARCHAR(20) NOT NULL,
    "sipUsername" VARCHAR(32) NOT NULL,
    "sipSecretEncrypted" TEXT NOT NULL,
    "secretVersion" INTEGER NOT NULL DEFAULT 1,
    "voicemailEnabled" BOOLEAN NOT NULL DEFAULT true,
    "voicemailPinEncrypted" TEXT,
    "outboundPermission" "OutboundPermission" NOT NULL DEFAULT 'INTERNAL_ONLY',
    "maxContacts" INTEGER NOT NULL DEFAULT 2,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "Extension_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConfigRevision" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "instanceId" VARCHAR(64) NOT NULL,
    "revisionNumber" INTEGER NOT NULL,
    "configHash" VARCHAR(64) NOT NULL,
    "status" "ConfigRevisionStatus" NOT NULL DEFAULT 'DRAFT',
    "snapshotJson" JSONB NOT NULL,
    "generatedManifest" JSONB NOT NULL,
    "createdByUserId" UUID,
    "createdByEmail" VARCHAR(254),
    "appliedAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConfigRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConfigApplyJob" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "instanceId" VARCHAR(64) NOT NULL,
    "revisionId" UUID NOT NULL,
    "previousRevisionId" UUID,
    "operation" VARCHAR(24) NOT NULL,
    "status" "ConfigApplyJobStatus" NOT NULL DEFAULT 'PENDING',
    "startedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMPTZ,
    "actorUserId" UUID,
    "actorEmail" VARCHAR(254),
    "correlationId" VARCHAR(64) NOT NULL,
    "reloadedModules" JSONB,
    "verifiedEndpoints" JSONB,
    "activeCallsDuringReload" INTEGER NOT NULL DEFAULT 0,
    "failureReason" TEXT,

    CONSTRAINT "ConfigApplyJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Extension_companyId_enabled_idx" ON "Extension"("companyId", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "Extension_companyId_number_key" ON "Extension"("companyId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "Extension_instanceId_sipUsername_key" ON "Extension"("instanceId", "sipUsername");

-- CreateIndex
CREATE INDEX "ConfigRevision_companyId_createdAt_idx" ON "ConfigRevision"("companyId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "ConfigRevision_instanceId_revisionNumber_key" ON "ConfigRevision"("instanceId", "revisionNumber");

-- CreateIndex
CREATE INDEX "ConfigApplyJob_companyId_startedAt_idx" ON "ConfigApplyJob"("companyId", "startedAt" DESC);

-- AddForeignKey
ALTER TABLE "Extension" ADD CONSTRAINT "Extension_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConfigRevision" ADD CONSTRAINT "ConfigRevision_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConfigApplyJob" ADD CONSTRAINT "ConfigApplyJob_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConfigApplyJob" ADD CONSTRAINT "ConfigApplyJob_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "ConfigRevision"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConfigApplyJob" ADD CONSTRAINT "ConfigApplyJob_previousRevisionId_fkey" FOREIGN KEY ("previousRevisionId") REFERENCES "ConfigRevision"("id") ON DELETE SET NULL ON UPDATE CASCADE;
