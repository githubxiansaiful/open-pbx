-- Phase 7: Voicemail, Call Recordings, Retention Jobs & Reporting

ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "recordingAnnouncementPrompt" VARCHAR(64);

CREATE TABLE "VoicemailMessage" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "instanceId" VARCHAR(64) NOT NULL DEFAULT 'gta-pbx-lab',
    "storageId" VARCHAR(64) NOT NULL,
    "mailbox" VARCHAR(16) NOT NULL,
    "folder" VARCHAR(16) NOT NULL DEFAULT 'INBOX',
    "spoolMsgNum" VARCHAR(32) NOT NULL,
    "asteriskMsgId" VARCHAR(64) NOT NULL,
    "callerIdRaw" VARCHAR(120),
    "callerNumber" VARCHAR(64) NOT NULL,
    "callerName" VARCHAR(120),
    "durationSeconds" INTEGER NOT NULL DEFAULT 0,
    "fileSizeBytes" INTEGER NOT NULL DEFAULT 0,
    "mimeType" VARCHAR(32) NOT NULL DEFAULT 'audio/wav',
    "isListened" BOOLEAN NOT NULL DEFAULT false,
    "listenedAt" TIMESTAMPTZ,
    "recordedAt" TIMESTAMPTZ NOT NULL,
    "deletedAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "VoicemailMessage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "VoicemailMessage_storageId_key" ON "VoicemailMessage"("storageId");
CREATE UNIQUE INDEX "VoicemailMessage_instanceId_mailbox_asteriskMsgId_key" ON "VoicemailMessage"("instanceId", "mailbox", "asteriskMsgId");
CREATE INDEX "VoicemailMessage_companyId_mailbox_recordedAt_idx" ON "VoicemailMessage"("companyId", "mailbox", "recordedAt" DESC);
CREATE INDEX "VoicemailMessage_companyId_deletedAt_recordedAt_idx" ON "VoicemailMessage"("companyId", "deletedAt", "recordedAt" DESC);
ALTER TABLE "VoicemailMessage" ADD CONSTRAINT "VoicemailMessage_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "Recording" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "instanceId" VARCHAR(64) NOT NULL DEFAULT 'gta-pbx-lab',
    "callSessionId" UUID,
    "linkedId" VARCHAR(150),
    "storageId" VARCHAR(64) NOT NULL,
    "fileName" VARCHAR(180) NOT NULL,
    "direction" "CallDirection" NOT NULL DEFAULT 'INTERNAL',
    "callerNumber" VARCHAR(80) NOT NULL,
    "calleeNumber" VARCHAR(80) NOT NULL,
    "consentAnnounced" BOOLEAN NOT NULL DEFAULT false,
    "durationSeconds" INTEGER NOT NULL DEFAULT 0,
    "fileSizeBytes" INTEGER NOT NULL DEFAULT 0,
    "mimeType" VARCHAR(32) NOT NULL DEFAULT 'audio/wav',
    "recordedAt" TIMESTAMPTZ NOT NULL,
    "expiresAt" TIMESTAMPTZ NOT NULL,
    "deletedAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "Recording_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Recording_storageId_key" ON "Recording"("storageId");
CREATE UNIQUE INDEX "Recording_instanceId_fileName_key" ON "Recording"("instanceId", "fileName");
CREATE INDEX "Recording_companyId_deletedAt_recordedAt_idx" ON "Recording"("companyId", "deletedAt", "recordedAt" DESC);
CREATE INDEX "Recording_companyId_expiresAt_idx" ON "Recording"("companyId", "expiresAt");
ALTER TABLE "Recording" ADD CONSTRAINT "Recording_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Recording" ADD CONSTRAINT "Recording_callSessionId_fkey" FOREIGN KEY ("callSessionId") REFERENCES "CallSession"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "RetentionJobRun" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "actorUserId" UUID,
    "actorEmail" VARCHAR(254),
    "mode" VARCHAR(16) NOT NULL,
    "retentionDays" INTEGER NOT NULL,
    "cutoffAt" TIMESTAMPTZ NOT NULL,
    "recordingsMatched" INTEGER NOT NULL DEFAULT 0,
    "recordingsDeleted" INTEGER NOT NULL DEFAULT 0,
    "voicemailsMatched" INTEGER NOT NULL DEFAULT 0,
    "voicemailsDeleted" INTEGER NOT NULL DEFAULT 0,
    "bytesReclaimed" BIGINT NOT NULL DEFAULT 0,
    "detailsJson" JSONB,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RetentionJobRun_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "RetentionJobRun_companyId_createdAt_idx" ON "RetentionJobRun"("companyId", "createdAt" DESC);
ALTER TABLE "RetentionJobRun" ADD CONSTRAINT "RetentionJobRun_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
