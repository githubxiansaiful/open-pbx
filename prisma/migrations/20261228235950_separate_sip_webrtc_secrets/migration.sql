-- Separate regular SIP authentication credentials from browser WebRTC credentials
ALTER TABLE "Extension"
  ADD COLUMN IF NOT EXISTS "webrtcSecretEncrypted" TEXT,
  ADD COLUMN IF NOT EXISTS "webrtcSecretVersion" INTEGER NOT NULL DEFAULT 1;
