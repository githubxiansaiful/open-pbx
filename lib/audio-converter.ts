import crypto from "node:crypto";

export const MAX_AUDIO_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_AUDIO_DURATION_MS = 300_000; // 5 minutes
export const TARGET_SAMPLE_RATE = 8000;
export const ALLOWED_AUDIO_MIME_TYPES = new Set([
  "audio/wav",
  "audio/x-wav",
  "audio/wave",
  "audio/vnd.wave",
]);

export interface ConvertedAudioPrompt {
  wavBuffer: Buffer;
  ulawBuffer: Buffer;
  durationMs: number;
  sampleRate: number;
  channels: number;
  sha256: string;
}

export class AudioValidationError extends Error {
  readonly code: string;

  constructor(message: string, code = "INVALID_AUDIO") {
    super(message);
    this.name = "AudioValidationError";
    this.code = code;
  }
}

/**
 * Generates an opaque, path-traversal-proof storage key safe for Asterisk Playback/Background.
 */
export function generateAudioStorageKey(): string {
  return `prompt_${crypto.randomBytes(12).toString("hex")}`;
}

export function sanitizeOriginalFilename(raw: string): string {
  const base = raw.replace(/\\/g, "/").split("/").pop() ?? "prompt.wav";
  const cleaned = base.replace(/[^A-Za-z0-9._ -]/g, "_").trim();
  return (cleaned || "prompt.wav").slice(0, 180);
}

/**
 * ITU-T G.711 u-law compression of a 16-bit signed linear PCM sample.
 */
function linear16ToUlaw(sample: number): number {
  const BIAS = 0x84;
  const CLIP = 32635;

  let sign = 0;
  let pcm = sample;
  if (pcm < 0) {
    sign = 0x80;
    pcm = -pcm;
  }
  if (pcm > CLIP) pcm = CLIP;
  pcm += BIAS;

  let exponent = 7;
  for (let expMask = 0x4000; (pcm & expMask) === 0 && exponent > 0; exponent--, expMask >>= 1) {
    // find highest set bit
  }
  const mantissa = (pcm >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

function encodePcm16MonoWav(samples: Int16Array, sampleRate: number): Buffer {
  const dataBytes = samples.length * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16); // PCM fmt chunk size
  buf.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
  buf.writeUInt16LE(1, 22); // Mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // ByteRate = sampleRate * numChannels * bitsPerSample/8
  buf.writeUInt16LE(2, 32); // BlockAlign
  buf.writeUInt16LE(16, 34); // BitsPerSample
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < samples.length; i++) {
    buf.writeInt16LE(samples[i], 44 + i * 2);
  }
  return buf;
}

/**
 * Validates and safely converts a PCM/IEEE-float WAV buffer into Asterisk-canonical
 * 8000 Hz mono 16-bit PCM WAV + 8000 Hz G.711 u-law (.ulaw) without invoking any shell tools.
 */
export function validateAndConvertWav(
  input: Buffer,
  mimeType: string,
): ConvertedAudioPrompt {
  if (!Buffer.isBuffer(input) || input.length < 44) {
    throw new AudioValidationError("Audio file is empty or too small to be a valid WAV file.");
  }
  if (input.length > MAX_AUDIO_UPLOAD_BYTES) {
    throw new AudioValidationError(
      `Audio file exceeds the ${Math.round(MAX_AUDIO_UPLOAD_BYTES / (1024 * 1024))} MB size limit.`,
      "PAYLOAD_TOO_LARGE",
    );
  }
  const normalizedMime = mimeType.split(";")[0].trim().toLowerCase();
  if (normalizedMime && !ALLOWED_AUDIO_MIME_TYPES.has(normalizedMime)) {
    throw new AudioValidationError(
      `Unsupported audio MIME type '${normalizedMime}'. Upload uncompressed PCM WAV (.wav) audio.`,
      "UNSUPPORTED_MEDIA_TYPE",
    );
  }

  // Strict RIFF/WAVE magic header verification
  if (input.toString("ascii", 0, 4) !== "RIFF" || input.toString("ascii", 8, 12) !== "WAVE") {
    throw new AudioValidationError(
      "File signature is not a valid RIFF/WAVE audio file.",
      "INVALID_MAGIC",
    );
  }

  // Parse RIFF sub-chunks safely
  let offset = 12;
  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataStart = -1;
  let dataLength = 0;

  while (offset + 8 <= input.length) {
    const chunkId = input.toString("ascii", offset, offset + 4);
    const chunkSize = input.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;

    if (bodyStart + chunkSize > input.length) {
      throw new AudioValidationError("WAV file is truncated or contains a corrupt chunk length.");
    }

    if (chunkId === "fmt ") {
      if (chunkSize < 16) {
        throw new AudioValidationError("WAV fmt chunk is malformed.");
      }
      audioFormat = input.readUInt16LE(bodyStart);
      numChannels = input.readUInt16LE(bodyStart + 2);
      sampleRate = input.readUInt32LE(bodyStart + 4);
      bitsPerSample = input.readUInt16LE(bodyStart + 14);
    } else if (chunkId === "data") {
      dataStart = bodyStart;
      dataLength = chunkSize;
      break;
    }

    // RIFF chunks are word-aligned (padded to even byte boundary)
    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (dataStart === -1 || dataLength === 0) {
    throw new AudioValidationError("WAV file contains no audio data chunk.");
  }
  if (audioFormat !== 1 && audioFormat !== 3) {
    throw new AudioValidationError(
      `Unsupported WAV codec format (${audioFormat}). Only uncompressed PCM (1) or IEEE Float (3) WAV is supported.`,
    );
  }
  if (numChannels < 1 || numChannels > 2) {
    throw new AudioValidationError(
      `Unsupported channel count (${numChannels}). Only mono (1) or stereo (2) WAV files are supported.`,
    );
  }
  if (sampleRate < 8000 || sampleRate > 96000) {
    throw new AudioValidationError(
      `Unsupported sample rate (${sampleRate} Hz). Expected between 8000 Hz and 96000 Hz.`,
    );
  }
  if (
    (audioFormat === 1 && ![8, 16, 24].includes(bitsPerSample)) ||
    (audioFormat === 3 && bitsPerSample !== 32)
  ) {
    throw new AudioValidationError(
      `Unsupported bit depth (${bitsPerSample}-bit). Use 8/16/24-bit PCM or 32-bit float WAV.`,
    );
  }

  const bytesPerSample = bitsPerSample / 8;
  const frameSize = bytesPerSample * numChannels;
  const totalFrames = Math.floor(dataLength / frameSize);
  if (totalFrames < 160) {
    throw new AudioValidationError("Audio clip is too short (minimum 20 ms required).");
  }

  const durationMs = Math.round((totalFrames / sampleRate) * 1000);
  if (durationMs > MAX_AUDIO_DURATION_MS) {
    throw new AudioValidationError(
      `Audio duration (${Math.round(durationMs / 1000)}s) exceeds the 300 second maximum.`,
    );
  }

  // Decode into normalized float32 mono buffer [-1.0, 1.0]
  const monoFloat = new Float32Array(totalFrames);
  for (let i = 0; i < totalFrames; i++) {
    let sum = 0;
    for (let ch = 0; ch < numChannels; ch++) {
      const pos = dataStart + i * frameSize + ch * bytesPerSample;
      let val = 0;
      if (audioFormat === 1 && bitsPerSample === 8) {
        val = (input.readUInt8(pos) - 128) / 128;
      } else if (audioFormat === 1 && bitsPerSample === 16) {
        val = input.readInt16LE(pos) / 32768;
      } else if (audioFormat === 1 && bitsPerSample === 24) {
        const raw =
          input[pos] | (input[pos + 1] << 8) | ((input[pos + 2] << 24) >> 8);
        val = raw / 8388608;
      } else if (audioFormat === 3 && bitsPerSample === 32) {
        val = input.readFloatLE(pos);
      }
      sum += val;
    }
    monoFloat[i] = Math.max(-1, Math.min(1, sum / numChannels));
  }

  // Linearly resample to Asterisk canonical 8000 Hz
  const targetFrames = Math.max(1, Math.round((totalFrames * TARGET_SAMPLE_RATE) / sampleRate));
  const pcm16 = new Int16Array(targetFrames);
  const ulaw = Buffer.alloc(targetFrames);
  const ratio = totalFrames / targetFrames;

  for (let i = 0; i < targetFrames; i++) {
    const srcIdx = i * ratio;
    const idx0 = Math.floor(srcIdx);
    const idx1 = Math.min(totalFrames - 1, idx0 + 1);
    const frac = srcIdx - idx0;
    const interpolated = monoFloat[idx0] * (1 - frac) + monoFloat[idx1] * frac;
    const clamped = Math.max(-1, Math.min(1, interpolated));
    const sample16 = Math.round(clamped * 32767);
    pcm16[i] = sample16;
    ulaw[i] = linear16ToUlaw(sample16);
  }

  const wavBuffer = encodePcm16MonoWav(pcm16, TARGET_SAMPLE_RATE);
  const sha256 = crypto.createHash("sha256").update(wavBuffer).digest("hex");

  return {
    wavBuffer,
    ulawBuffer: ulaw,
    durationMs: Math.round((targetFrames / TARGET_SAMPLE_RATE) * 1000),
    sampleRate: TARGET_SAMPLE_RATE,
    channels: 1,
    sha256,
  };
}

/**
 * Utility for deterministic WAV fixture creation (used in unit/integration tests).
 */
export function createToneWavBuffer(
  freqHz = 440,
  durationMs = 1000,
  sampleRate = 16000,
  channels = 1,
): Buffer {
  const frames = Math.round((sampleRate * durationMs) / 1000);
  const dataBytes = frames * channels * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < frames; i++) {
    const sample = Math.round(
      Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 12000,
    );
    for (let ch = 0; ch < channels; ch++) {
      buf.writeInt16LE(sample, 44 + (i * channels + ch) * 2);
    }
  }
  return buf;
}
