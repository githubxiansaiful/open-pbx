import assert from "node:assert/strict";
import test from "node:test";
import {
  AudioValidationError,
  MAX_AUDIO_UPLOAD_BYTES,
  createToneWavBuffer,
  sanitizeOriginalFilename,
  validateAndConvertWav,
} from "../../lib/audio-converter.ts";
import {
  evaluateBusinessSchedule,
  formatHolidayGotoIfTime,
  formatWindowGotoIfTime,
  type EvaluableSchedule,
} from "../../lib/schedule-engine.ts";
import { validateRouteGraph } from "../../lib/route-graph.ts";

test("audio-converter converts 44.1kHz stereo WAV to Asterisk 8kHz mono WAV + G.711 ulaw", () => {
  const input = createToneWavBuffer(440, 1000, 44100, 2);
  const converted = validateAndConvertWav(input, "audio/wav");

  assert.equal(converted.sampleRate, 8000);
  assert.equal(converted.channels, 1);
  assert.ok(converted.durationMs >= 980 && converted.durationMs <= 1020);
  assert.equal(converted.wavBuffer.toString("ascii", 0, 4), "RIFF");
  assert.equal(converted.wavBuffer.toString("ascii", 8, 12), "WAVE");
  assert.equal(converted.wavBuffer.readUInt16LE(22), 1); // mono
  assert.equal(converted.wavBuffer.readUInt32LE(24), 8000); // 8kHz
  assert.equal(converted.ulawBuffer.length, 8000); // 1 second at 8000 samples/sec
});

test("audio-converter rejects spoofed MIME, non-WAV magic bytes, oversized buffers, and path traversal filenames", () => {
  const validWav = createToneWavBuffer(440, 500, 16000, 1);

  assert.throws(
    () => validateAndConvertWav(validWav, "application/x-sh"),
    (err: unknown) => err instanceof AudioValidationError && err.code === "UNSUPPORTED_MEDIA_TYPE",
  );

  assert.throws(
    () => validateAndConvertWav(Buffer.from("#!/bin/sh\necho pwned\n".repeat(10)), "audio/wav"),
    (err: unknown) => err instanceof AudioValidationError && err.code === "INVALID_MAGIC",
  );

  const oversized = Buffer.alloc(MAX_AUDIO_UPLOAD_BYTES + 64);
  assert.throws(
    () => validateAndConvertWav(oversized, "audio/wav"),
    (err: unknown) => err instanceof AudioValidationError && err.code === "PAYLOAD_TOO_LARGE",
  );

  assert.equal(sanitizeOriginalFilename("../../etc/passwd;rm -rf.wav"), "passwd_rm -rf.wav");
});

test("schedule-engine evaluates America/Toronto business hours, holidays, and DST spring/fall edge cases", () => {
  const schedule: EvaluableSchedule = {
    id: "sched-1",
    name: "Toronto Office",
    slug: "toronto-main",
    timezone: "America/Toronto",
    openDestType: "IVR",
    openDestValue: "main-ivr",
    closedDestType: "VOICEMAIL",
    closedDestValue: "102",
    windows: [
      { dayOfWeek: 0, startTime: "09:00", endTime: "17:00" }, // Sun (for DST Sunday checks)
      { dayOfWeek: 1, startTime: "09:00", endTime: "17:00" }, // Mon
    ],
    holidays: [
      { name: "Canada Day", date: "2026-07-01", allDay: true, startTime: null, endTime: null },
      { name: "Early Close", date: "2026-12-24", allDay: false, startTime: "12:00", endTime: "23:59" },
    ],
  };

  // Standard Time (EST = UTC-5): Monday 2026-03-02 13:30Z -> 08:30 EST -> CLOSED
  const beforeDst = evaluateBusinessSchedule(schedule, new Date("2026-03-02T13:30:00Z"));
  assert.equal(beforeDst.isOpen, false);
  assert.equal(beforeDst.localTime, "08:30");
  assert.equal(beforeDst.destinationType, "VOICEMAIL");

  // DST Spring Forward in America/Toronto occurs 2026-03-08 02:00 EST -> 03:00 EDT (UTC-4)
  // Same UTC clock 13:30Z on Sunday 2026-03-08 is now 09:30 EDT -> OPEN!
  const afterSpringForward = evaluateBusinessSchedule(schedule, new Date("2026-03-08T13:30:00Z"));
  assert.equal(afterSpringForward.isOpen, true);
  assert.equal(afterSpringForward.localTime, "09:30");
  assert.equal(afterSpringForward.destinationType, "IVR");

  // DST Fall Back in America/Toronto occurs 2026-11-01 02:00 EDT -> 01:00 EST (UTC-5)
  // On 2026-11-01 13:30Z -> back to 08:30 EST -> CLOSED!
  const afterFallBack = evaluateBusinessSchedule(schedule, new Date("2026-11-01T13:30:00Z"));
  assert.equal(afterFallBack.isOpen, false);
  assert.equal(afterFallBack.localTime, "08:30");

  // All-day holiday override (2026-07-01 15:00Z = 11:00 EDT) -> HOLIDAY_CLOSED
  const canadaDay = evaluateBusinessSchedule(schedule, new Date("2026-07-01T15:00:00Z"));
  assert.equal(canadaDay.state, "HOLIDAY_CLOSED");
  assert.equal(canadaDay.matchedHoliday, "Canada Day");

  assert.equal(
    formatWindowGotoIfTime({ dayOfWeek: 1, startTime: "09:00", endTime: "17:00" }, "America/Toronto"),
    "09:00-17:00,mon,*,*,America/Toronto",
  );
  assert.equal(
    formatHolidayGotoIfTime(schedule.holidays[0], "America/Toronto"),
    "*,1,jul,America/Toronto".replace("*,1,", "*,*,1,"),
  );
});

test("route-graph validates acyclic call flows and detects multi-hop loops and dangling targets", () => {
  const validGraph = validateRouteGraph({
    extensionNumbers: ["101", "102"],
    audioAssetIds: ["audio-1"],
    inboundRoutes: [
      {
        id: "in-1",
        name: "Main DID",
        destinationType: "SCHEDULE",
        destinationValue: "office-hours",
        fallbackType: "VOICEMAIL",
        fallbackValue: "102",
        enabled: true,
      },
    ],
    schedules: [
      {
        id: "s-1",
        name: "Office Hours",
        slug: "office-hours",
        openDestType: "IVR",
        openDestValue: "main-ivr",
        closedDestType: "VOICEMAIL",
        closedDestValue: "102",
        enabled: true,
      },
    ],
    ivrMenus: [
      {
        id: "i-1",
        name: "Main IVR",
        slug: "main-ivr",
        greetingAssetId: "audio-1",
        invalidDestType: "VOICEMAIL",
        invalidDestValue: "102",
        timeoutDestType: "RING_GROUP",
        timeoutDestValue: "sales-rg",
        options: [
          { digit: "1", destinationType: "RING_GROUP", destinationValue: "sales-rg" },
          { digit: "2", destinationType: "QUEUE", destinationValue: "support-q" },
        ],
        enabled: true,
      },
    ],
    ringGroups: [
      {
        id: "rg-1",
        name: "Sales",
        slug: "sales-rg",
        members: ["101", "102"],
        fallbackType: "QUEUE",
        fallbackValue: "support-q",
        enabled: true,
      },
    ],
    queues: [
      {
        id: "q-1",
        name: "Support",
        slug: "support-q",
        members: ["101"],
        overflowType: "VOICEMAIL",
        overflowValue: "102",
        enabled: true,
      },
    ],
  });
  assert.equal(validGraph.valid, true, validGraph.errors.join("; "));
  assert.equal(validGraph.cycles.length, 0);

  // Introduce a multi-hop cycle: schedule -> ivr -> ringgroup -> schedule, plus missing extension
  const cyclicGraph = validateRouteGraph({
    extensionNumbers: ["101"],
    audioAssetIds: [],
    inboundRoutes: [],
    schedules: [
      {
        id: "s-1",
        name: "Loop Schedule",
        slug: "loop-sched",
        openDestType: "IVR",
        openDestValue: "loop-ivr",
        closedDestType: "HANGUP",
        closedDestValue: "hangup",
        enabled: true,
      },
    ],
    ivrMenus: [
      {
        id: "i-1",
        name: "Loop IVR",
        slug: "loop-ivr",
        greetingAssetId: null,
        invalidDestType: "HANGUP",
        invalidDestValue: "hangup",
        timeoutDestType: "HANGUP",
        timeoutDestValue: "hangup",
        options: [{ digit: "1", destinationType: "RING_GROUP", destinationValue: "loop-rg" }],
        enabled: true,
      },
    ],
    ringGroups: [
      {
        id: "rg-1",
        name: "Loop RG",
        slug: "loop-rg",
        members: ["101", "999"],
        fallbackType: "SCHEDULE",
        fallbackValue: "loop-sched",
        enabled: true,
      },
    ],
    queues: [],
  });

  assert.equal(cyclicGraph.valid, false);
  assert.equal(cyclicGraph.cycles.length, 1);
  assert.ok(cyclicGraph.errors.some((e) => e.includes("Routing loop detected")));
  assert.ok(cyclicGraph.errors.some((e) => e.includes("999")));
});
