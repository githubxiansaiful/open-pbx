import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyLinkedCall,
  mapDeviceStateToPresence,
  type RawCdrLegInput,
} from "../../packages/contracts/pbx.ts";

function makeLeg(overrides: Partial<RawCdrLegInput> = {}): RawCdrLegInput {
  return {
    id: BigInt(1),
    uniqueid: "1700000000.1",
    linkedid: "1700000000.1",
    src: "101",
    dst: "102",
    clid: '"Lab User 101" <101>',
    dcontext: "from-internal",
    channel: "PJSIP/101-00000001",
    dstchannel: "PJSIP/102-00000002",
    lastapp: "Dial",
    disposition: "ANSWERED",
    duration: 12,
    billsec: 10,
    call_start: new Date("2026-12-28T10:00:00Z"),
    call_answer: new Date("2026-12-28T10:00:02Z"),
    call_end: new Date("2026-12-28T10:00:12Z"),
    ...overrides,
  };
}

test("classifyLinkedCall collapses multi-leg busy-to-voicemail call into one VOICEMAIL session", () => {
  const leg1 = makeLeg({
    id: BigInt(10),
    lastapp: "Dial",
    disposition: "BUSY",
    duration: 1,
    billsec: 0,
    call_answer: null,
    call_end: new Date("2026-12-28T10:00:01Z"),
  });
  const leg2 = makeLeg({
    id: BigInt(11),
    lastapp: "VoiceMail",
    disposition: "ANSWERED",
    duration: 14,
    billsec: 14,
    call_start: new Date("2026-12-28T10:00:01Z"),
    call_answer: new Date("2026-12-28T10:00:01Z"),
    call_end: new Date("2026-12-28T10:00:15Z"),
  });

  const result = classifyLinkedCall([leg1, leg2], ["CHAN_START", "ANSWER", "HANGUP"]);
  assert.equal(result.disposition, "VOICEMAIL");
  assert.equal(result.direction, "INTERNAL");
  assert.equal(result.callerNumber, "101");
  assert.equal(result.callerName, "Lab User 101");
  assert.equal(result.calleeNumber, "102");
  assert.equal(result.durationSeconds, 15);
});

test("classifyLinkedCall classifies bridged answered call, abandoned call, missed call, and blocked call", () => {
  const answered = classifyLinkedCall([makeLeg()], ["BRIDGE_ENTER", "BRIDGE_EXIT"]);
  assert.equal(answered.disposition, "ANSWERED");

  const abandoned = classifyLinkedCall([
    makeLeg({ disposition: "NO ANSWER", duration: 5, billsec: 0, call_answer: null }),
  ]);
  assert.equal(abandoned.disposition, "ABANDONED");

  const missed = classifyLinkedCall([
    makeLeg({ disposition: "NO ANSWER", duration: 20, billsec: 0, call_answer: null }),
  ]);
  assert.equal(missed.disposition, "MISSED");

  const blocked = classifyLinkedCall([
    makeLeg({
      dst: "914165550199",
      lastapp: "Playback",
      disposition: "ANSWERED",
      duration: 1,
      billsec: 0,
    }),
  ]);
  assert.equal(blocked.disposition, "FAILED");
});

test("mapDeviceStateToPresence distinguishes available, ringing, busy, offline, and unregistered", () => {
  assert.equal(mapDeviceStateToPresence("NOT_INUSE", "Reachable"), "available");
  assert.equal(mapDeviceStateToPresence("RINGING", "Reachable"), "ringing");
  assert.equal(mapDeviceStateToPresence("INUSE", "Reachable"), "busy");
  assert.equal(mapDeviceStateToPresence("UNAVAILABLE", "Unreachable"), "offline");
  assert.equal(mapDeviceStateToPresence("UNAVAILABLE", null), "unregistered");
});
