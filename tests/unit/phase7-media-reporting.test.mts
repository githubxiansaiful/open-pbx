import assert from "node:assert/strict";
import test from "node:test";
import { createToneWavBuffer } from "../../lib/audio-converter.ts";
import {
  csvCell,
  parseAsteriskVoicemailTxt,
  parseHttpRangeHeader,
  parseRecordingFileName,
  readWavDurationSeconds,
} from "../../lib/media-utils.ts";
import { buildCallReport, serializeCallReportCsv } from "../../lib/reporting-engine.ts";

test("parseAsteriskVoicemailTxt parses real Asterisk msg0000.txt fields accurately", () => {
  const sample = [
    "; Message Information file",
    "[message]",
    "origmailbox=102",
    'callerid="Lab User 101" <101>',
    "origtime=1798398801",
    "msg_id=1798398801-00000000",
    "duration=4",
  ].join("\n");

  const parsed = parseAsteriskVoicemailTxt(sample, "102", "msg0000");
  assert.equal(parsed.mailbox, "102");
  assert.equal(parsed.callerName, "Lab User 101");
  assert.equal(parsed.callerNumber, "101");
  assert.equal(parsed.origTimeEpoch, 1798398801);
  assert.equal(parsed.asteriskMsgId, "1798398801-00000000");
  assert.equal(parsed.durationSeconds, 4);
});

test("parseHttpRangeHeader handles valid partial ranges, open-ended, suffix, and invalid/416 ranges", () => {
  assert.equal(parseHttpRangeHeader(null, 1000), null);

  assert.deepEqual(parseHttpRangeHeader("bytes=0-99", 1000), {
    start: 0,
    end: 99,
    chunkLength: 100,
  });

  assert.deepEqual(parseHttpRangeHeader("bytes=900-", 1000), {
    start: 900,
    end: 999,
    chunkLength: 100,
  });

  assert.deepEqual(parseHttpRangeHeader("bytes=-250", 1000), {
    start: 750,
    end: 999,
    chunkLength: 250,
  });

  assert.equal(parseHttpRangeHeader("bytes=1500-2000", 1000), "UNSATISFIABLE");
  assert.equal(parseHttpRangeHeader("bytes=500-100", 1000), "UNSATISFIABLE");
  assert.equal(parseHttpRangeHeader("bytes=0-10,20-30", 1000), "UNSATISFIABLE");
  assert.equal(parseHttpRangeHeader("items=0-5", 1000), "UNSATISFIABLE");
});

test("parseRecordingFileName & readWavDurationSeconds extract metadata safely", () => {
  const wav = createToneWavBuffer(440, 2000, 8000, 1);
  assert.equal(readWavDurationSeconds(wav), 2);

  const parsed = parseRecordingFileName(
    "rec-20261228T031500Z-101-102-gta-pbx-lab-1798400000.1.wav",
    new Date(0),
  );
  assert.equal(parsed.callerNumber, "101");
  assert.equal(parsed.calleeNumber, "102");
  assert.equal(parsed.linkedId, "gta-pbx-lab-1798400000.1");
  assert.equal(parsed.recordedAt.toISOString(), "2026-12-28T03:15:00.000Z");
});

test("reporting-engine aggregates linked calls accurately and neutralizes CSV formula injection", () => {
  const report = buildCallReport(
    [
      {
        id: "c1",
        linkedId: "L1",
        direction: "INTERNAL",
        disposition: "ANSWERED",
        callerNumber: "101",
        calleeNumber: "102",
        startedAt: new Date("2026-12-28T15:00:00Z"),
        durationSeconds: 30,
        billableSeconds: 24,
        legCount: 2,
      },
      {
        id: "c2",
        linkedId: "L2",
        direction: "INBOUND",
        disposition: "VOICEMAIL",
        callerNumber: "14165550199",
        calleeNumber: "102",
        startedAt: new Date("2026-12-28T16:00:00Z"),
        durationSeconds: 18,
        billableSeconds: 0,
        legCount: 2,
      },
      {
        id: "c3",
        linkedId: "L3",
        direction: "OUTBOUND",
        disposition: "MISSED",
        callerNumber: "101",
        calleeNumber: "14165550123",
        startedAt: new Date("2026-12-28T17:00:00Z"),
        durationSeconds: 10,
        billableSeconds: 0,
        legCount: 1,
      },
    ],
    "America/Toronto",
  );

  assert.equal(report.totalCalls, 3);
  assert.equal(report.answeredCalls, 1);
  assert.equal(report.voicemailCalls, 1);
  assert.equal(report.missedCalls, 1);
  assert.equal(report.answerRatePct, 33.3);
  assert.equal(report.avgTalkSeconds, 24);
  assert.equal(report.byDirection.INTERNAL, 1);
  assert.equal(report.byDirection.INBOUND, 1);
  assert.equal(report.byDirection.OUTBOUND, 1);
  assert.equal(report.dailyTrend.length, 1);
  assert.equal(report.dailyTrend[0].date, "2026-12-28");

  assert.equal(csvCell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");
  const csv = serializeCallReportCsv([
    {
      id: "c1",
      linkedId: "L1",
      direction: "INTERNAL",
      disposition: "ANSWERED",
      callerNumber: "101",
      calleeNumber: "102",
      startedAt: new Date("2026-12-28T15:00:00Z"),
      durationSeconds: 30,
      billableSeconds: 24,
      legCount: 2,
    },
  ]);
  assert.ok(csv.includes("LinkedId,StartedAtUTC,Direction"));
  assert.ok(csv.includes("L1,2026-12-28T15:00:00.000Z,INTERNAL,ANSWERED,101,102,30,24,2"));
});
