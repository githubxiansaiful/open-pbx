-- Phase 6: IVR, Ring Groups, Queues, Schedules & Audio Assets

-- Extend RouteDestinationType enum
ALTER TYPE "RouteDestinationType" ADD VALUE IF NOT EXISTS 'IVR';
ALTER TYPE "RouteDestinationType" ADD VALUE IF NOT EXISTS 'RING_GROUP';
ALTER TYPE "RouteDestinationType" ADD VALUE IF NOT EXISTS 'QUEUE';
ALTER TYPE "RouteDestinationType" ADD VALUE IF NOT EXISTS 'SCHEDULE';

-- Widen InboundRoute destination values to hold UUIDs or slugs cleanly
ALTER TABLE "InboundRoute" ALTER COLUMN "destinationValue" TYPE VARCHAR(64);
ALTER TABLE "InboundRoute" ALTER COLUMN "fallbackValue" TYPE VARCHAR(64);

-- Create new enums
CREATE TYPE "RingStrategy" AS ENUM ('RINGALL', 'HUNT', 'MEMORYHUNT');
CREATE TYPE "QueueStrategy" AS ENUM ('RINGALL', 'LEASTRECENT', 'FEWESTCALLS', 'RRMEMORY', 'LINEAR');

-- Create AudioAsset
CREATE TABLE "AudioAsset" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "instanceId" VARCHAR(64) NOT NULL DEFAULT 'gta-pbx-lab',
    "name" VARCHAR(80) NOT NULL,
    "description" VARCHAR(200),
    "storageKey" VARCHAR(64) NOT NULL,
    "originalFilename" VARCHAR(180) NOT NULL,
    "mimeType" VARCHAR(64) NOT NULL,
    "originalSizeBytes" INTEGER NOT NULL,
    "convertedSizeBytes" INTEGER NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "sampleRate" INTEGER NOT NULL DEFAULT 8000,
    "channels" INTEGER NOT NULL DEFAULT 1,
    "sha256" VARCHAR(64) NOT NULL,
    "uploadedByUserId" UUID,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "AudioAsset_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AudioAsset_storageKey_key" ON "AudioAsset"("storageKey");
CREATE INDEX "AudioAsset_companyId_createdAt_idx" ON "AudioAsset"("companyId", "createdAt" DESC);
ALTER TABLE "AudioAsset" ADD CONSTRAINT "AudioAsset_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Create IvrMenu & IvrOption
CREATE TABLE "IvrMenu" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "instanceId" VARCHAR(64) NOT NULL DEFAULT 'gta-pbx-lab',
    "name" VARCHAR(80) NOT NULL,
    "slug" VARCHAR(32) NOT NULL,
    "greetingAssetId" UUID,
    "builtInPrompt" VARCHAR(64),
    "timeoutSeconds" INTEGER NOT NULL DEFAULT 5,
    "maxRetries" INTEGER NOT NULL DEFAULT 2,
    "invalidDestType" "RouteDestinationType" NOT NULL DEFAULT 'HANGUP',
    "invalidDestValue" VARCHAR(64) NOT NULL DEFAULT 'hangup',
    "timeoutDestType" "RouteDestinationType" NOT NULL DEFAULT 'HANGUP',
    "timeoutDestValue" VARCHAR(64) NOT NULL DEFAULT 'hangup',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "IvrMenu_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "IvrMenu_companyId_slug_key" ON "IvrMenu"("companyId", "slug");
CREATE UNIQUE INDEX "IvrMenu_instanceId_slug_key" ON "IvrMenu"("instanceId", "slug");
CREATE INDEX "IvrMenu_companyId_enabled_idx" ON "IvrMenu"("companyId", "enabled");
ALTER TABLE "IvrMenu" ADD CONSTRAINT "IvrMenu_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "IvrMenu" ADD CONSTRAINT "IvrMenu_greetingAssetId_fkey" FOREIGN KEY ("greetingAssetId") REFERENCES "AudioAsset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "IvrOption" (
    "id" UUID NOT NULL,
    "ivrMenuId" UUID NOT NULL,
    "digit" VARCHAR(2) NOT NULL,
    "label" VARCHAR(64) NOT NULL,
    "destinationType" "RouteDestinationType" NOT NULL,
    "destinationValue" VARCHAR(64) NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IvrOption_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "IvrOption_ivrMenuId_digit_key" ON "IvrOption"("ivrMenuId", "digit");
CREATE INDEX "IvrOption_ivrMenuId_idx" ON "IvrOption"("ivrMenuId");
ALTER TABLE "IvrOption" ADD CONSTRAINT "IvrOption_ivrMenuId_fkey" FOREIGN KEY ("ivrMenuId") REFERENCES "IvrMenu"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Create RingGroup & RingGroupMember
CREATE TABLE "RingGroup" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "instanceId" VARCHAR(64) NOT NULL DEFAULT 'gta-pbx-lab',
    "name" VARCHAR(80) NOT NULL,
    "slug" VARCHAR(32) NOT NULL,
    "strategy" "RingStrategy" NOT NULL DEFAULT 'RINGALL',
    "ringTimeoutSeconds" INTEGER NOT NULL DEFAULT 15,
    "fallbackType" "RouteDestinationType" NOT NULL DEFAULT 'VOICEMAIL',
    "fallbackValue" VARCHAR(64),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "RingGroup_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RingGroup_companyId_slug_key" ON "RingGroup"("companyId", "slug");
CREATE UNIQUE INDEX "RingGroup_instanceId_slug_key" ON "RingGroup"("instanceId", "slug");
CREATE INDEX "RingGroup_companyId_enabled_idx" ON "RingGroup"("companyId", "enabled");
ALTER TABLE "RingGroup" ADD CONSTRAINT "RingGroup_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "RingGroupMember" (
    "id" UUID NOT NULL,
    "ringGroupId" UUID NOT NULL,
    "extensionNumber" VARCHAR(16) NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "RingGroupMember_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RingGroupMember_ringGroupId_extensionNumber_key" ON "RingGroupMember"("ringGroupId", "extensionNumber");
CREATE INDEX "RingGroupMember_ringGroupId_position_idx" ON "RingGroupMember"("ringGroupId", "position");
ALTER TABLE "RingGroupMember" ADD CONSTRAINT "RingGroupMember_ringGroupId_fkey" FOREIGN KEY ("ringGroupId") REFERENCES "RingGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Create Queue & QueueMember
CREATE TABLE "Queue" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "instanceId" VARCHAR(64) NOT NULL DEFAULT 'gta-pbx-lab',
    "name" VARCHAR(80) NOT NULL,
    "slug" VARCHAR(32) NOT NULL,
    "strategy" "QueueStrategy" NOT NULL DEFAULT 'RINGALL',
    "timeoutSeconds" INTEGER NOT NULL DEFAULT 15,
    "maxWaitSeconds" INTEGER NOT NULL DEFAULT 30,
    "maxCallers" INTEGER NOT NULL DEFAULT 10,
    "wrapupTimeSeconds" INTEGER NOT NULL DEFAULT 0,
    "joinEmpty" BOOLEAN NOT NULL DEFAULT false,
    "overflowType" "RouteDestinationType" NOT NULL DEFAULT 'VOICEMAIL',
    "overflowValue" VARCHAR(64),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "Queue_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Queue_companyId_slug_key" ON "Queue"("companyId", "slug");
CREATE UNIQUE INDEX "Queue_instanceId_slug_key" ON "Queue"("instanceId", "slug");
CREATE INDEX "Queue_companyId_enabled_idx" ON "Queue"("companyId", "enabled");
ALTER TABLE "Queue" ADD CONSTRAINT "Queue_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "QueueMember" (
    "id" UUID NOT NULL,
    "queueId" UUID NOT NULL,
    "extensionNumber" VARCHAR(16) NOT NULL,
    "penalty" INTEGER NOT NULL DEFAULT 0,
    "paused" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "QueueMember_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "QueueMember_queueId_extensionNumber_key" ON "QueueMember"("queueId", "extensionNumber");
CREATE INDEX "QueueMember_queueId_penalty_idx" ON "QueueMember"("queueId", "penalty");
ALTER TABLE "QueueMember" ADD CONSTRAINT "QueueMember_queueId_fkey" FOREIGN KEY ("queueId") REFERENCES "Queue"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Create BusinessSchedule, ScheduleWindow, ScheduleHoliday
CREATE TABLE "BusinessSchedule" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "instanceId" VARCHAR(64) NOT NULL DEFAULT 'gta-pbx-lab',
    "name" VARCHAR(80) NOT NULL,
    "slug" VARCHAR(32) NOT NULL,
    "timezone" VARCHAR(64) NOT NULL DEFAULT 'America/Toronto',
    "openDestType" "RouteDestinationType" NOT NULL,
    "openDestValue" VARCHAR(64) NOT NULL,
    "closedDestType" "RouteDestinationType" NOT NULL,
    "closedDestValue" VARCHAR(64) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "BusinessSchedule_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BusinessSchedule_companyId_slug_key" ON "BusinessSchedule"("companyId", "slug");
CREATE UNIQUE INDEX "BusinessSchedule_instanceId_slug_key" ON "BusinessSchedule"("instanceId", "slug");
CREATE INDEX "BusinessSchedule_companyId_enabled_idx" ON "BusinessSchedule"("companyId", "enabled");
ALTER TABLE "BusinessSchedule" ADD CONSTRAINT "BusinessSchedule_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ScheduleWindow" (
    "id" UUID NOT NULL,
    "scheduleId" UUID NOT NULL,
    "dayOfWeek" INTEGER NOT NULL,
    "startTime" VARCHAR(5) NOT NULL,
    "endTime" VARCHAR(5) NOT NULL,

    CONSTRAINT "ScheduleWindow_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ScheduleWindow_scheduleId_dayOfWeek_idx" ON "ScheduleWindow"("scheduleId", "dayOfWeek");
ALTER TABLE "ScheduleWindow" ADD CONSTRAINT "ScheduleWindow_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "BusinessSchedule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ScheduleHoliday" (
    "id" UUID NOT NULL,
    "scheduleId" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "date" VARCHAR(10) NOT NULL,
    "allDay" BOOLEAN NOT NULL DEFAULT true,
    "startTime" VARCHAR(5),
    "endTime" VARCHAR(5),

    CONSTRAINT "ScheduleHoliday_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ScheduleHoliday_scheduleId_date_key" ON "ScheduleHoliday"("scheduleId", "date");
CREATE INDEX "ScheduleHoliday_scheduleId_date_idx" ON "ScheduleHoliday"("scheduleId", "date");
ALTER TABLE "ScheduleHoliday" ADD CONSTRAINT "ScheduleHoliday_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "BusinessSchedule"("id") ON DELETE CASCADE ON UPDATE CASCADE;
