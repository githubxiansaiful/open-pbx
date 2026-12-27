-- Phase 8: Browser Softphone (WebRTC endpoint capability per extension)

ALTER TABLE "Extension" ADD COLUMN IF NOT EXISTS "webrtcEnabled" BOOLEAN NOT NULL DEFAULT true;
