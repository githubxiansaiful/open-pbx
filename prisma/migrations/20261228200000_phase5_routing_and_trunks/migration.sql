-- CreateEnum
CREATE TYPE "TrunkProviderType" AS ENUM ('SIMULATED_LOCAL', 'SIP_REGISTER', 'SIP_IP_AUTH');

-- CreateEnum
CREATE TYPE "CallerIdPolicy" AS ENUM ('FORCE_TRUNK', 'TRUNK_DEFAULT', 'EXTENSION_CID');

-- CreateEnum
CREATE TYPE "RouteDestinationType" AS ENUM ('EXTENSION', 'VOICEMAIL', 'HANGUP');

-- CreateTable
CREATE TABLE "Trunk" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "instanceId" VARCHAR(64) NOT NULL DEFAULT 'gta-pbx-lab',
    "name" VARCHAR(80) NOT NULL,
    "slug" VARCHAR(32) NOT NULL,
    "providerType" "TrunkProviderType" NOT NULL DEFAULT 'SIMULATED_LOCAL',
    "host" VARCHAR(128) NOT NULL,
    "port" INTEGER NOT NULL DEFAULT 5080,
    "transport" VARCHAR(12) NOT NULL DEFAULT 'udp',
    "username" VARCHAR(64),
    "secretEncrypted" TEXT,
    "fromDomain" VARCHAR(128),
    "outboundCallerId" VARCHAR(32),
    "callerIdPolicy" "CallerIdPolicy" NOT NULL DEFAULT 'FORCE_TRUNK',
    "matchIp" VARCHAR(64),
    "maxChannels" INTEGER NOT NULL DEFAULT 5,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "Trunk_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InboundRoute" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "instanceId" VARCHAR(64) NOT NULL DEFAULT 'gta-pbx-lab',
    "name" VARCHAR(80) NOT NULL,
    "didPattern" VARCHAR(32) NOT NULL,
    "trunkId" UUID,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "destinationType" "RouteDestinationType" NOT NULL DEFAULT 'EXTENSION',
    "destinationValue" VARCHAR(32) NOT NULL,
    "fallbackType" "RouteDestinationType" NOT NULL DEFAULT 'VOICEMAIL',
    "fallbackValue" VARCHAR(32),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "InboundRoute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutboundRoute" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "instanceId" VARCHAR(64) NOT NULL DEFAULT 'gta-pbx-lab',
    "name" VARCHAR(80) NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "pattern" VARCHAR(40) NOT NULL,
    "stripDigits" INTEGER NOT NULL DEFAULT 0,
    "prependDigits" VARCHAR(16) NOT NULL DEFAULT '',
    "requiredPermission" "OutboundPermission" NOT NULL DEFAULT 'LOCAL',
    "callerIdOverride" VARCHAR(32),
    "primaryTrunkId" UUID NOT NULL,
    "secondaryTrunkId" UUID,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "OutboundRoute_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Trunk_companyId_enabled_idx" ON "Trunk"("companyId", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "Trunk_companyId_slug_key" ON "Trunk"("companyId", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "Trunk_instanceId_slug_key" ON "Trunk"("instanceId", "slug");

-- CreateIndex
CREATE INDEX "InboundRoute_companyId_priority_idx" ON "InboundRoute"("companyId", "priority");

-- CreateIndex
CREATE INDEX "InboundRoute_companyId_didPattern_idx" ON "InboundRoute"("companyId", "didPattern");

-- CreateIndex
CREATE INDEX "OutboundRoute_companyId_priority_idx" ON "OutboundRoute"("companyId", "priority");

-- AddForeignKey
ALTER TABLE "Trunk" ADD CONSTRAINT "Trunk_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InboundRoute" ADD CONSTRAINT "InboundRoute_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InboundRoute" ADD CONSTRAINT "InboundRoute_trunkId_fkey" FOREIGN KEY ("trunkId") REFERENCES "Trunk"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutboundRoute" ADD CONSTRAINT "OutboundRoute_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutboundRoute" ADD CONSTRAINT "OutboundRoute_primaryTrunkId_fkey" FOREIGN KEY ("primaryTrunkId") REFERENCES "Trunk"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutboundRoute" ADD CONSTRAINT "OutboundRoute_secondaryTrunkId_fkey" FOREIGN KEY ("secondaryTrunkId") REFERENCES "Trunk"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
