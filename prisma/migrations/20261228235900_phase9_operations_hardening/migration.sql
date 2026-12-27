-- Phase 9: Operations, Hardening, Storage Quotas, Fraud Controls, Encrypted Backups & Health Alerts

ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "storageQuotaMb" INTEGER NOT NULL DEFAULT 1024;
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "maxConcurrentOutbound" INTEGER NOT NULL DEFAULT 5;
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "maxOutboundPerHour" INTEGER NOT NULL DEFAULT 60;
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "blockInternationalDefault" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "BackupRecord" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "actorUserId" UUID,
    "actorEmail" VARCHAR(254),
    "backupKey" VARCHAR(80) NOT NULL,
    "status" VARCHAR(24) NOT NULL,
    "encrypted" BOOLEAN NOT NULL DEFAULT true,
    "sizeBytes" BIGINT NOT NULL DEFAULT 0,
    "sha256" VARCHAR(64) NOT NULL,
    "includedScopes" JSONB NOT NULL,
    "restoreVerified" BOOLEAN NOT NULL DEFAULT false,
    "notes" VARCHAR(255),
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BackupRecord_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BackupRecord_backupKey_key" ON "BackupRecord"("backupKey");
CREATE INDEX "BackupRecord_companyId_createdAt_idx" ON "BackupRecord"("companyId", "createdAt" DESC);
ALTER TABLE "BackupRecord" ADD CONSTRAINT "BackupRecord_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "SystemAlert" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "severity" VARCHAR(16) NOT NULL,
    "category" VARCHAR(32) NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "message" TEXT NOT NULL,
    "metadata" JSONB,
    "acknowledgedAt" TIMESTAMPTZ,
    "acknowledgedBy" VARCHAR(254),
    "resolvedAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SystemAlert_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SystemAlert_companyId_resolvedAt_createdAt_idx" ON "SystemAlert"("companyId", "resolvedAt", "createdAt" DESC);
CREATE INDEX "SystemAlert_companyId_code_resolvedAt_idx" ON "SystemAlert"("companyId", "code", "resolvedAt");
ALTER TABLE "SystemAlert" ADD CONSTRAINT "SystemAlert_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
