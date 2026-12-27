import crypto from "node:crypto";
import {
  PERMISSION_RANK,
  type OutboundPermissionLevel,
  type RouteDestinationKind,
} from "./routing-engine.ts";
import {
  formatHolidayGotoIfTime,
  formatWindowGotoIfTime,
  isValidHhmm,
  isValidIsoDate,
  type ScheduleHolidaySpec,
  type ScheduleWindowSpec,
} from "./schedule-engine.ts";
import { validateRouteGraph } from "./route-graph.ts";
import { isValidTimeZone } from "./utils.ts";

export interface ProvisionableExtension {
  number: string;
  displayName: string;
  callerIdName: string;
  callerIdNumber: string;
  sipUsername: string;
  sipSecret: string;
  webrtcSecret?: string | null;
  voicemailEnabled: boolean;
  voicemailPin: string | null;
  outboundPermission?: OutboundPermissionLevel;
  maxContacts: number;
  webrtcEnabled?: boolean;
  enabled: boolean;
}

export interface ExpectedPjsipAuth {
  objectName: string;
  username: string;
  passwordSha256: string;
}

export interface ProvisionableTrunk {
  id: string;
  name: string;
  slug: string;
  providerType: "SIMULATED_LOCAL" | "SIP_REGISTER" | "SIP_IP_AUTH";
  host: string;
  port: number;
  transport: string;
  username: string | null;
  secret: string | null;
  fromDomain: string | null;
  outboundCallerId: string | null;
  callerIdPolicy: "FORCE_TRUNK" | "TRUNK_DEFAULT" | "EXTENSION_CID";
  matchIp: string | null;
  maxChannels: number;
  enabled: boolean;
}

export interface ProvisionableInboundRoute {
  id: string;
  name: string;
  didPattern: string;
  trunkId: string | null;
  priority: number;
  destinationType: RouteDestinationKind;
  destinationValue: string;
  fallbackType: RouteDestinationKind;
  fallbackValue: string | null;
  enabled: boolean;
}

export interface ProvisionableOutboundRoute {
  id: string;
  name: string;
  priority: number;
  pattern: string;
  stripDigits: number;
  prependDigits: string;
  requiredPermission: OutboundPermissionLevel;
  callerIdOverride: string | null;
  primaryTrunkId: string;
  secondaryTrunkId: string | null;
  enabled: boolean;
}

export interface ProvisionableAudioAsset {
  id: string;
  name: string;
  storageKey: string;
}

export interface ProvisionableIvrMenu {
  id: string;
  name: string;
  slug: string;
  greetingAssetId: string | null;
  builtInPrompt: string | null;
  timeoutSeconds: number;
  maxRetries: number;
  invalidDestType: RouteDestinationKind;
  invalidDestValue: string;
  timeoutDestType: RouteDestinationKind;
  timeoutDestValue: string;
  options: ReadonlyArray<{
    digit: string;
    label: string;
    destinationType: RouteDestinationKind;
    destinationValue: string;
  }>;
  enabled: boolean;
}

export interface ProvisionableRingGroup {
  id: string;
  name: string;
  slug: string;
  strategy: "RINGALL" | "HUNT" | "MEMORYHUNT";
  ringTimeoutSeconds: number;
  members: readonly string[];
  fallbackType: RouteDestinationKind;
  fallbackValue: string | null;
  enabled: boolean;
}

export interface ProvisionableQueue {
  id: string;
  name: string;
  slug: string;
  strategy: "RINGALL" | "LEASTRECENT" | "FEWESTCALLS" | "RRMEMORY" | "LINEAR";
  timeoutSeconds: number;
  maxWaitSeconds: number;
  maxCallers: number;
  wrapupTimeSeconds: number;
  joinEmpty: boolean;
  members: ReadonlyArray<{
    extensionNumber: string;
    penalty: number;
    paused: boolean;
  }>;
  overflowType: RouteDestinationKind;
  overflowValue: string | null;
  enabled: boolean;
}

export interface ProvisionableSchedule {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  openDestType: RouteDestinationKind;
  openDestValue: string;
  closedDestType: RouteDestinationKind;
  closedDestValue: string;
  windows: readonly ScheduleWindowSpec[];
  holidays: readonly ScheduleHolidaySpec[];
  enabled: boolean;
}

export interface ProvisionableRecordingPolicy {
  enabled: boolean;
  consentRequired: boolean;
  announcementPrompt: string | null;
}

export interface ProvisionableFraudPolicy {
  maxConcurrentOutbound: number;
  blockInternationalDefault: boolean;
}

export type ManagedAsteriskFile =
  | "pjsip_endpoints.conf"
  | "extensions_internal.conf"
  | "voicemail_boxes.conf"
  | "pjsip_trunks.conf"
  | "extensions_inbound.conf"
  | "extensions_outbound.conf"
  | "extensions_ivr.conf"
  | "extensions_ringgroups.conf"
  | "queues_generated.conf"
  | "extensions_queues.conf"
  | "extensions_schedules.conf";

export interface GeneratedAsteriskBundle {
  files: Record<ManagedAsteriskFile, string>;
  manifest: Record<string, string>;
  configHash: string;
  enabledNumbers: string[];
  enabledWebrtcEndpoints: string[];
  enabledTrunkEndpoints: string[];
  expectedAuths: ExpectedPjsipAuth[];
}

export interface ConfigValidationResult {
  valid: boolean;
  errors: string[];
  bundle?: GeneratedAsteriskBundle;
}

const EXTENSION_NUMBER_RE = /^[1-9]\d{2,5}$/;
const SIP_USERNAME_RE = /^[A-Za-z0-9._-]{3,64}$/;
const SAFE_LABEL_RE = /^[A-Za-z0-9 ._'-]{1,64}$/;
const SAFE_SIP_SECRET_RE = /^[A-Za-z0-9!@#%^&*_-]{12,64}$/;
const SAFE_PIN_RE = /^\d{4,8}$/;
const SAFE_HOST_RE = /^[A-Za-z0-9.-]{1,128}$/;
const SAFE_SLUG_RE = /^[a-z0-9_-]{3,24}$/;
const SAFE_STORAGE_KEY_RE = /^prompt_[a-f0-9]{24}$/;
const SAFE_BUILTIN_PROMPT_RE = /^[a-z0-9_/-]{1,48}$/;
const SAFE_MATCH_IP_RE = /^[0-9a-fA-F.:/]{3,64}$/;
const SAFE_DID_RE = /^(ANY|\d{3,20})$/;
const SAFE_PATTERN_RE = /^[0-9XZN]{2,32}\.?$/;
const SAFE_DIGITS_RE = /^\d{0,20}$/;
const SAFE_DIGIT_RE = /^[0-9*#]$/;

function hasUnsafeAsteriskChars(value: string): boolean {
  return /[\r\n\0;[\]$(){}"\\=]/.test(value);
}

function sha256(content: string): string {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex");
}

/**
 * Renders an inline dialplan jump/execution block for any Phase 5/6 destination type.
 * When `inlineExtensionWithFallback` is true, EXTENSION dials inline and falls through so a caller-defined
 * fallback label can follow immediately; otherwise EXTENSION transfers into [from-internal-local-only].
 */
function renderDestinationStep(
  destType: RouteDestinationKind,
  destValue: string | null,
  label: string,
  inlineExtensionWithFallback = false,
): string[] {
  if (destType === "EXTENSION" && destValue) {
    if (inlineExtensionWithFallback) {
      return [
        ` same => n(${label}),Set(DIAL_CONTACTS=\${PJSIP_DIAL_CONTACTS(${destValue})})`,
        ` same => n,GotoIf(\$["\${DIAL_CONTACTS}" = ""]?${label}_done)`,
        ` same => n,Dial(\${DIAL_CONTACTS},\${INTERNAL_DIAL_TIMEOUT})`,
        ` same => n(${label}_done),NoOp(Primary extension ${destValue} finished with \${DIALSTATUS})`,
      ];
    }
    return [` same => n(${label}),Goto(from-internal-local-only,${destValue},1)`];
  }
  if (destType === "VOICEMAIL" && destValue) {
    return [
      ` same => n(${label}),VoiceMail(${destValue}@default,u)`,
      " same => n,Hangup()",
    ];
  }
  if (destType === "IVR" && destValue) {
    return [` same => n(${label}),Goto(ivr-${destValue},s,1)`];
  }
  if (destType === "RING_GROUP" && destValue) {
    return [` same => n(${label}),Goto(ringgroup-${destValue},s,1)`];
  }
  if (destType === "QUEUE" && destValue) {
    return [` same => n(${label}),Goto(queue-${destValue},s,1)`];
  }
  if (destType === "SCHEDULE" && destValue) {
    return [` same => n(${label}),Goto(schedule-${destValue},s,1)`];
  }
  return [` same => n(${label}),Hangup(21)`];
}

export function validateAndGenerateExtensionConfig(
  extensions: readonly ProvisionableExtension[],
  opts: {
    externalIp: string;
    trunks?: readonly ProvisionableTrunk[];
    inboundRoutes?: readonly ProvisionableInboundRoute[];
    outboundRoutes?: readonly ProvisionableOutboundRoute[];
    audioAssets?: readonly ProvisionableAudioAsset[];
    ivrMenus?: readonly ProvisionableIvrMenu[];
    ringGroups?: readonly ProvisionableRingGroup[];
    queues?: readonly ProvisionableQueue[];
    schedules?: readonly ProvisionableSchedule[];
    recordingPolicy?: ProvisionableRecordingPolicy;
    fraudPolicy?: ProvisionableFraudPolicy;
  },
): ConfigValidationResult {
  const errors: string[] = [];
  const trunks = opts.trunks ?? [];
  const inboundRoutes = opts.inboundRoutes ?? [];
  const outboundRoutes = opts.outboundRoutes ?? [];
  const audioAssets = opts.audioAssets ?? [];
  const ivrMenus = opts.ivrMenus ?? [];
  const ringGroups = opts.ringGroups ?? [];
  const queues = opts.queues ?? [];
  const schedules = opts.schedules ?? [];

  if (!SAFE_HOST_RE.test(opts.externalIp) || hasUnsafeAsteriskChars(opts.externalIp)) {
    errors.push("ASTERISK_EXTERNAL_IP contains unsafe characters.");
  }

  // Validate extensions
  const seenNumbers = new Set<string>();
  const seenUsernames = new Set<string>();
  const allExtensionNumbers: string[] = [];

  for (const ext of extensions) {
    if (!EXTENSION_NUMBER_RE.test(ext.number) || hasUnsafeAsteriskChars(ext.number)) {
      errors.push(
        `Extension number '${ext.number}' must be 3–6 digits without leading zero or special characters.`,
      );
    }
    if (seenNumbers.has(ext.number)) {
      errors.push(`Duplicate extension number '${ext.number}'.`);
    }
    seenNumbers.add(ext.number);
    allExtensionNumbers.push(ext.number);

    if (!SIP_USERNAME_RE.test(ext.sipUsername) || hasUnsafeAsteriskChars(ext.sipUsername)) {
      errors.push(`Extension ${ext.number}: SIP username contains invalid characters.`);
    }
    if (seenUsernames.has(ext.sipUsername)) {
      errors.push(`Duplicate SIP username '${ext.sipUsername}'.`);
    }
    seenUsernames.add(ext.sipUsername);

    if (!SAFE_LABEL_RE.test(ext.displayName) || hasUnsafeAsteriskChars(ext.displayName)) {
      errors.push(
        `Extension ${ext.number}: display name contains disallowed characters or dialplan expressions.`,
      );
    }
    if (!SAFE_LABEL_RE.test(ext.callerIdName) || hasUnsafeAsteriskChars(ext.callerIdName)) {
      errors.push(`Extension ${ext.number}: Caller ID name contains disallowed characters.`);
    }
    if (!EXTENSION_NUMBER_RE.test(ext.callerIdNumber) || hasUnsafeAsteriskChars(ext.callerIdNumber)) {
      errors.push(`Extension ${ext.number}: Caller ID number must be 3–6 digits.`);
    }
    if (!SAFE_SIP_SECRET_RE.test(ext.sipSecret) || hasUnsafeAsteriskChars(ext.sipSecret)) {
      errors.push(
        `Extension ${ext.number}: SIP secret must be 12–64 safe characters without newlines or brackets.`,
      );
    }
    if (ext.webrtcEnabled !== false && ext.webrtcSecret !== undefined && ext.webrtcSecret !== null) {
      if (!SAFE_SIP_SECRET_RE.test(ext.webrtcSecret) || hasUnsafeAsteriskChars(ext.webrtcSecret)) {
        errors.push(
          `Extension ${ext.number}: WebRTC secret must be 12–64 safe characters without newlines or brackets.`,
        );
      }
    }
    if (!Number.isInteger(ext.maxContacts) || ext.maxContacts < 1 || ext.maxContacts > 5) {
      errors.push(`Extension ${ext.number}: maxContacts must be an integer between 1 and 5.`);
    }
    if (ext.voicemailEnabled) {
      if (!ext.voicemailPin || !SAFE_PIN_RE.test(ext.voicemailPin)) {
        errors.push(
          `Extension ${ext.number}: voicemail PIN must be 4–8 digits when voicemail is enabled.`,
        );
      }
    }
  }

  const enabledSorted = extensions
    .filter((e) => e.enabled)
    .sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }));

  if (enabledSorted.length === 0) {
    errors.push("At least one enabled extension is required before applying PBX configuration.");
  }

  // Validate trunks
  const trunkById = new Map<string, ProvisionableTrunk>();
  const seenSlugs = new Set<string>();
  for (const t of trunks) {
    if (!SAFE_SLUG_RE.test(t.slug) || hasUnsafeAsteriskChars(t.slug)) {
      errors.push(`Trunk '${t.name}': slug '${t.slug}' must be 3–24 lowercase alphanumeric/hyphen characters.`);
    }
    if (seenSlugs.has(t.slug)) {
      errors.push(`Duplicate trunk slug '${t.slug}'.`);
    }
    seenSlugs.add(t.slug);
    trunkById.set(t.id, t);

    if (!SAFE_HOST_RE.test(t.host) || hasUnsafeAsteriskChars(t.host)) {
      errors.push(`Trunk '${t.slug}': invalid host '${t.host}'.`);
    }
    if (!Number.isInteger(t.port) || t.port < 1 || t.port > 65535) {
      errors.push(`Trunk '${t.slug}': port must be 1–65535.`);
    }
    if (t.username && (!SIP_USERNAME_RE.test(t.username) || hasUnsafeAsteriskChars(t.username))) {
      errors.push(`Trunk '${t.slug}': invalid username.`);
    }
    if (t.secret && hasUnsafeAsteriskChars(t.secret)) {
      errors.push(`Trunk '${t.slug}': secret contains unsafe characters.`);
    }
    if (t.matchIp && (!SAFE_MATCH_IP_RE.test(t.matchIp) || hasUnsafeAsteriskChars(t.matchIp))) {
      errors.push(`Trunk '${t.slug}': invalid match IP/CIDR '${t.matchIp}'.`);
    }
    if (t.outboundCallerId && !SAFE_DIGITS_RE.test(t.outboundCallerId)) {
      errors.push(`Trunk '${t.slug}': outboundCallerId must be digits only.`);
    }
    if (!Number.isInteger(t.maxChannels) || t.maxChannels < 1 || t.maxChannels > 500) {
      errors.push(`Trunk '${t.slug}': maxChannels must be 1–500.`);
    }
  }

  // Validate audio assets
  const audioById = new Map<string, ProvisionableAudioAsset>();
  for (const a of audioAssets) {
    if (!SAFE_STORAGE_KEY_RE.test(a.storageKey) || hasUnsafeAsteriskChars(a.storageKey)) {
      errors.push(`Audio asset '${a.name}': unsafe storage key.`);
    }
    audioById.set(a.id, a);
  }

  // Validate IVR menus
  const seenIvrSlugs = new Set<string>();
  for (const ivr of ivrMenus) {
    if (!SAFE_SLUG_RE.test(ivr.slug) || hasUnsafeAsteriskChars(ivr.slug)) {
      errors.push(`IVR '${ivr.name}': invalid slug '${ivr.slug}'.`);
    }
    if (seenIvrSlugs.has(ivr.slug)) {
      errors.push(`Duplicate IVR slug '${ivr.slug}'.`);
    }
    seenIvrSlugs.add(ivr.slug);
    if (ivr.builtInPrompt && (!SAFE_BUILTIN_PROMPT_RE.test(ivr.builtInPrompt) || hasUnsafeAsteriskChars(ivr.builtInPrompt))) {
      errors.push(`IVR '${ivr.name}': invalid built-in prompt '${ivr.builtInPrompt}'.`);
    }
    if (!Number.isInteger(ivr.timeoutSeconds) || ivr.timeoutSeconds < 2 || ivr.timeoutSeconds > 30) {
      errors.push(`IVR '${ivr.name}': timeoutSeconds must be 2–30.`);
    }
    if (!Number.isInteger(ivr.maxRetries) || ivr.maxRetries < 0 || ivr.maxRetries > 5) {
      errors.push(`IVR '${ivr.name}': maxRetries must be 0–5.`);
    }
    const seenDigits = new Set<string>();
    for (const opt of ivr.options) {
      if (!SAFE_DIGIT_RE.test(opt.digit)) {
        errors.push(`IVR '${ivr.name}': invalid DTMF digit '${opt.digit}'.`);
      }
      if (seenDigits.has(opt.digit)) {
        errors.push(`IVR '${ivr.name}': duplicate DTMF digit '${opt.digit}'.`);
      }
      seenDigits.add(opt.digit);
    }
  }

  // Validate Ring Groups
  const seenRgSlugs = new Set<string>();
  for (const rg of ringGroups) {
    if (!SAFE_SLUG_RE.test(rg.slug) || hasUnsafeAsteriskChars(rg.slug)) {
      errors.push(`Ring group '${rg.name}': invalid slug '${rg.slug}'.`);
    }
    if (seenRgSlugs.has(rg.slug)) {
      errors.push(`Duplicate ring group slug '${rg.slug}'.`);
    }
    seenRgSlugs.add(rg.slug);
    if (!Number.isInteger(rg.ringTimeoutSeconds) || rg.ringTimeoutSeconds < 5 || rg.ringTimeoutSeconds > 120) {
      errors.push(`Ring group '${rg.name}': ringTimeoutSeconds must be 5–120.`);
    }
  }

  // Validate Queues
  const seenQueueSlugs = new Set<string>();
  for (const q of queues) {
    if (!SAFE_SLUG_RE.test(q.slug) || hasUnsafeAsteriskChars(q.slug)) {
      errors.push(`Queue '${q.name}': invalid slug '${q.slug}'.`);
    }
    if (seenQueueSlugs.has(q.slug)) {
      errors.push(`Duplicate queue slug '${q.slug}'.`);
    }
    seenQueueSlugs.add(q.slug);
    if (!Number.isInteger(q.timeoutSeconds) || q.timeoutSeconds < 5 || q.timeoutSeconds > 120) {
      errors.push(`Queue '${q.name}': timeoutSeconds must be 5–120.`);
    }
    if (!Number.isInteger(q.maxWaitSeconds) || q.maxWaitSeconds < 3 || q.maxWaitSeconds > 600) {
      errors.push(`Queue '${q.name}': maxWaitSeconds must be 3–600.`);
    }
  }

  // Validate Schedules
  const seenSchedSlugs = new Set<string>();
  for (const s of schedules) {
    if (!SAFE_SLUG_RE.test(s.slug) || hasUnsafeAsteriskChars(s.slug)) {
      errors.push(`Schedule '${s.name}': invalid slug '${s.slug}'.`);
    }
    if (seenSchedSlugs.has(s.slug)) {
      errors.push(`Duplicate schedule slug '${s.slug}'.`);
    }
    seenSchedSlugs.add(s.slug);
    if (!isValidTimeZone(s.timezone) || hasUnsafeAsteriskChars(s.timezone)) {
      errors.push(`Schedule '${s.name}': invalid IANA timezone '${s.timezone}'.`);
    }
    for (const w of s.windows) {
      if (!Number.isInteger(w.dayOfWeek) || w.dayOfWeek < 0 || w.dayOfWeek > 6) {
        errors.push(`Schedule '${s.name}': invalid dayOfWeek ${w.dayOfWeek}.`);
      }
      if (!isValidHhmm(w.startTime) || !isValidHhmm(w.endTime) || w.endTime <= w.startTime) {
        errors.push(`Schedule '${s.name}': invalid window ${w.startTime}-${w.endTime}.`);
      }
    }
    for (const h of s.holidays) {
      if (!isValidIsoDate(h.date)) {
        errors.push(`Schedule '${s.name}': invalid holiday date '${h.date}'.`);
      }
      if (!h.allDay && (!h.startTime || !h.endTime || !isValidHhmm(h.startTime) || !isValidHhmm(h.endTime) || h.endTime <= h.startTime)) {
        errors.push(`Schedule '${s.name}': invalid partial holiday window for '${h.name}'.`);
      }
    }
  }

  // Validate inbound route patterns & trunk references
  for (const r of inboundRoutes) {
    if (!SAFE_DID_RE.test(r.didPattern) || hasUnsafeAsteriskChars(r.didPattern)) {
      errors.push(`Inbound route '${r.name}': DID pattern '${r.didPattern}' must be digits (3–20) or ANY.`);
    }
    if (r.trunkId && !trunkById.has(r.trunkId)) {
      errors.push(`Inbound route '${r.name}': references unknown trunk.`);
    }
  }

  // Validate full routing graph (references + cycle detection)
  const graphCheck = validateRouteGraph({
    extensionNumbers: allExtensionNumbers,
    audioAssetIds: audioAssets.map((a) => a.id),
    inboundRoutes,
    ivrMenus,
    ringGroups,
    queues: queues.map((q) => ({
      ...q,
      members: q.members.map((m) => m.extensionNumber),
    })),
    schedules,
  });
  if (!graphCheck.valid) {
    errors.push(...graphCheck.errors);
  }

  // Validate outbound routes
  for (const r of outboundRoutes) {
    const cleanPattern = r.pattern.trim().toUpperCase();
    if (!SAFE_PATTERN_RE.test(cleanPattern) || hasUnsafeAsteriskChars(cleanPattern)) {
      errors.push(
        `Outbound route '${r.name}': pattern '${r.pattern}' must contain only digits, X, Z, N, and optional trailing dot.`,
      );
    }
    if (!Number.isInteger(r.stripDigits) || r.stripDigits < 0 || r.stripDigits > 15) {
      errors.push(`Outbound route '${r.name}': stripDigits must be 0–15.`);
    }
    if (!SAFE_DIGITS_RE.test(r.prependDigits)) {
      errors.push(`Outbound route '${r.name}': prependDigits must be digits only.`);
    }
    if (r.callerIdOverride && !SAFE_DIGITS_RE.test(r.callerIdOverride)) {
      errors.push(`Outbound route '${r.name}': callerIdOverride must be digits only.`);
    }
    if (!trunkById.has(r.primaryTrunkId)) {
      errors.push(`Outbound route '${r.name}': primary trunk does not exist.`);
    }
    if (r.secondaryTrunkId && !trunkById.has(r.secondaryTrunkId)) {
      errors.push(`Outbound route '${r.name}': secondary trunk does not exist.`);
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  // ---------------------------------------------------------------------------
  // 1. Deterministic pjsip_endpoints.conf
  // ---------------------------------------------------------------------------
  const pjsipLines: string[] = [
    "; Managed deterministically by GTA PBX — DO NOT EDIT MANUALLY",
    "",
    "[lab-endpoint](!)",
    "type=endpoint",
    "transport=transport-udp",
    "disallow=all",
    "allow=ulaw",
    "allow=alaw",
    "direct_media=no",
    `media_address=${opts.externalIp}`,
    "rtp_symmetric=yes",
    "force_rport=yes",
    "rewrite_contact=yes",
    "dtmf_mode=rfc4733",
    "timers=yes",
    "ice_support=no",
    "",
    "[lab-auth](!)",
    "type=auth",
    "auth_type=userpass",
    "",
    "[lab-aor](!)",
    "type=aor",
    "remove_existing=yes",
    "qualify_frequency=30",
    "",
    "[webrtc-endpoint](!)",
    "type=endpoint",
    "webrtc=yes",
    "disallow=all",
    "allow=ulaw",
    "allow=alaw",
    "direct_media=no",
    `media_address=${opts.externalIp}`,
    "dtmf_mode=rfc4733",
    "timers=yes",
    "dtls_auto_generate_cert=yes",
    "use_avpf=yes",
    "media_encryption=dtls",
    "dtls_verify=fingerprint",
    "dtls_setup=actpass",
    "ice_support=yes",
    "media_use_received_transport=yes",
    "rtcp_mux=yes",
    "rtp_symmetric=yes",
    "force_rport=yes",
    "rewrite_contact=yes",
    "",
    "[webrtc-aor](!)",
    "type=aor",
    "max_contacts=2",
    "remove_existing=yes",
    "",
  ];

  const enabledWebrtcEndpoints: string[] = [];
  const expectedAuths: ExpectedPjsipAuth[] = [];

  for (const ext of enabledSorted) {
    const perm: OutboundPermissionLevel = ext.outboundPermission ?? "INTERNAL_ONLY";
    const effectiveWebrtcSecret = ext.webrtcSecret ?? ext.sipSecret;
    pjsipLines.push(`; --- Extension ${ext.number} (${ext.displayName}) ---`);
    pjsipLines.push(`[${ext.number}](lab-endpoint)`);
    pjsipLines.push(`context=from-internal-${perm}`);
    pjsipLines.push(`auth=${ext.number}-auth`);
    pjsipLines.push(`aors=${ext.number}`);
    pjsipLines.push(`callerid="${ext.callerIdName}" <${ext.callerIdNumber}>`);
    if (ext.voicemailEnabled) {
      pjsipLines.push(`mailboxes=${ext.number}@default`);
    }
    pjsipLines.push("");
    pjsipLines.push(`[${ext.number}-auth](lab-auth)`);
    pjsipLines.push(`username=${ext.sipUsername}`);
    pjsipLines.push(`password=${ext.sipSecret}`);
    pjsipLines.push("");
    pjsipLines.push(`[${ext.number}](lab-aor)`);
    pjsipLines.push(`max_contacts=${ext.maxContacts}`);
    pjsipLines.push("");

    expectedAuths.push({
      objectName: `${ext.number}-auth`,
      username: ext.sipUsername,
      passwordSha256: sha256(ext.sipSecret),
    });

    if (ext.webrtcEnabled !== false) {
      const wrId = `${ext.number}-webrtc`;
      enabledWebrtcEndpoints.push(wrId);
      pjsipLines.push(`; --- Browser WebRTC Endpoint ${wrId} ---`);
      pjsipLines.push(`[${wrId}](webrtc-endpoint)`);
      pjsipLines.push(`context=from-internal-${perm}`);
      pjsipLines.push(`auth=${wrId}-auth`);
      pjsipLines.push(`aors=${wrId}`);
      pjsipLines.push(`callerid="${ext.callerIdName}" <${ext.callerIdNumber}>`);
      if (ext.voicemailEnabled) {
        pjsipLines.push(`mailboxes=${ext.number}@default`);
      }
      pjsipLines.push("");
      pjsipLines.push(`[${wrId}-auth](lab-auth)`);
      pjsipLines.push(`username=${ext.sipUsername}-webrtc`);
      pjsipLines.push(`password=${effectiveWebrtcSecret}`);
      pjsipLines.push("");
      pjsipLines.push(`[${wrId}](webrtc-aor)`);
      pjsipLines.push("");

      expectedAuths.push({
        objectName: `${wrId}-auth`,
        username: `${ext.sipUsername}-webrtc`,
        passwordSha256: sha256(effectiveWebrtcSecret),
      });
    }
  }

  // ---------------------------------------------------------------------------
  // 2. Deterministic extensions_internal.conf
  // ---------------------------------------------------------------------------
  const recPolicy = opts.recordingPolicy ?? {
    enabled: false,
    consentRequired: true,
    announcementPrompt: null,
  };
  const safeAnnouncement =
    recPolicy.announcementPrompt &&
    SAFE_BUILTIN_PROMPT_RE.test(recPolicy.announcementPrompt) &&
    !hasUnsafeAsteriskChars(recPolicy.announcementPrompt)
      ? recPolicy.announcementPrompt
      : "beep";

  const mixMonitorLine =
    " same => n,MixMonitor(rec-${STRFTIME(${EPOCH},UTC,%Y%m%dT%H%M%SZ)}-${FILTER(0-9,${CALLERID(num)})}-${FILTER(0-9,${EXTEN})}-${FILTER(0-9a-zA-Z._-,${CHANNEL(linkedid)})}.wav,b)";

  const dialplanLines: string[] = [
    "; Managed deterministically by GTA PBX — DO NOT EDIT MANUALLY",
    `; Recording policy: ${recPolicy.enabled ? `ENABLED (consent=${recPolicy.consentRequired ? "required" : "optional"})` : "DISABLED (default)"}`,
    "",
  ];

  for (const ext of enabledSorted) {
    dialplanLines.push(
      `exten => ${ext.number},1,NoOp(Internal call from \${CALLERID(num)} to ${ext.number})`,
    );
    dialplanLines.push(` same => n,Set(SIP_C=\${PJSIP_DIAL_CONTACTS(${ext.number})})`);
    if (ext.webrtcEnabled !== false) {
      dialplanLines.push(` same => n,Set(WR_C=\${PJSIP_DIAL_CONTACTS(${ext.number}-webrtc)})`);
      dialplanLines.push(
        ` same => n,Set(DIAL_CONTACTS=\${IF(\$["\${SIP_C}" != "" & "\${WR_C}" != ""]?\${SIP_C}&\${WR_C}:\${SIP_C}\${WR_C})})`,
      );
    } else {
      dialplanLines.push(" same => n,Set(DIAL_CONTACTS=${SIP_C})");
    }
    if (ext.voicemailEnabled) {
      dialplanLines.push(` same => n,GotoIf(\$["\${DIAL_CONTACTS}" = ""]?unavail)`);
      if (recPolicy.enabled) {
        dialplanLines.push(mixMonitorLine);
      }
      const dialOpts =
        recPolicy.enabled && recPolicy.consentRequired ? `,A(${safeAnnouncement})` : "";
      dialplanLines.push(` same => n,Dial(\${DIAL_CONTACTS},\${INTERNAL_DIAL_TIMEOUT}${dialOpts})`);
      dialplanLines.push(` same => n,GotoIf(\$["\${DIALSTATUS}" = "BUSY"]?busy:unavail)`);
      dialplanLines.push(` same => n(busy),VoiceMail(${ext.number}@default,b)`);
      dialplanLines.push(" same => n,Hangup()");
      dialplanLines.push(` same => n(unavail),VoiceMail(${ext.number}@default,u)`);
      dialplanLines.push(" same => n,Hangup()");
    } else {
      dialplanLines.push(` same => n,GotoIf(\$["\${DIAL_CONTACTS}" = ""]?noans)`);
      if (recPolicy.enabled) {
        dialplanLines.push(mixMonitorLine);
      }
      const dialOpts =
        recPolicy.enabled && recPolicy.consentRequired ? `,A(${safeAnnouncement})` : "";
      dialplanLines.push(` same => n,Dial(\${DIAL_CONTACTS},\${INTERNAL_DIAL_TIMEOUT}${dialOpts})`);
      dialplanLines.push(` same => n(noans),Hangup()`);
    }
    dialplanLines.push("");
  }

  // ---------------------------------------------------------------------------
  // 3. Deterministic voicemail_boxes.conf
  // ---------------------------------------------------------------------------
  const vmLines: string[] = [
    "; Managed deterministically by GTA PBX — DO NOT EDIT MANUALLY",
  ];
  for (const ext of enabledSorted) {
    if (ext.voicemailEnabled && ext.voicemailPin) {
      vmLines.push(`${ext.number} => ${ext.voicemailPin},${ext.displayName},,,tz=toronto`);
    }
  }
  vmLines.push("");

  // ---------------------------------------------------------------------------
  // 4. Deterministic pjsip_trunks.conf
  // ---------------------------------------------------------------------------
  const enabledTrunks = trunks
    .filter((t) => t.enabled)
    .sort((a, b) => a.slug.localeCompare(b.slug));
  const enabledTrunkEndpoints: string[] = [];

  const trunkLines: string[] = [
    "; Managed deterministically by GTA PBX — SIP Trunks",
    "",
  ];

  for (const t of enabledTrunks) {
    const epName = `trunk-${t.slug}`;
    enabledTrunkEndpoints.push(epName);

    trunkLines.push(`; --- Trunk ${t.name} (${t.providerType}) ---`);
    trunkLines.push(`[${epName}]`);
    trunkLines.push("type=endpoint");
    trunkLines.push("transport=transport-udp");
    trunkLines.push("context=from-trunk");
    trunkLines.push("disallow=all");
    trunkLines.push("allow=ulaw");
    trunkLines.push("allow=alaw");
    trunkLines.push("direct_media=no");
    trunkLines.push(`media_address=${opts.externalIp}`);
    trunkLines.push("rtp_symmetric=yes");
    trunkLines.push("force_rport=yes");
    trunkLines.push("rewrite_contact=yes");
    trunkLines.push("dtmf_mode=rfc4733");
    trunkLines.push("send_pai=yes");
    trunkLines.push("send_rpid=yes");
    trunkLines.push(`aors=${epName}`);
    if (t.fromDomain) {
      trunkLines.push(`from_domain=${t.fromDomain}`);
    }
    if (t.username && t.secret) {
      trunkLines.push(`outbound_auth=${epName}-auth`);
      if (t.providerType === "SIP_REGISTER") {
        trunkLines.push(`from_user=${t.username}`);
      }
    }
    trunkLines.push("");

    trunkLines.push(`[${epName}]`);
    trunkLines.push("type=aor");
    trunkLines.push(`contact=sip:${t.host}:${t.port}`);
    trunkLines.push("qualify_frequency=60");
    trunkLines.push("");

    if (t.username && t.secret) {
      trunkLines.push(`[${epName}-auth]`);
      trunkLines.push("type=auth");
      trunkLines.push("auth_type=userpass");
      trunkLines.push(`username=${t.username}`);
      trunkLines.push(`password=${t.secret}`);
      trunkLines.push("");

      expectedAuths.push({
        objectName: `${epName}-auth`,
        username: t.username,
        passwordSha256: sha256(t.secret),
      });

      if (t.providerType === "SIP_REGISTER") {
        trunkLines.push(`[${epName}-reg]`);
        trunkLines.push("type=registration");
        trunkLines.push("transport=transport-udp");
        trunkLines.push(`outbound_auth=${epName}-auth`);
        trunkLines.push(`server_uri=sip:${t.host}:${t.port}`);
        trunkLines.push(`client_uri=sip:${t.username}@${t.fromDomain ?? t.host}`);
        trunkLines.push(`contact_user=${t.username}`);
        trunkLines.push("retry_interval=60");
        trunkLines.push("");
      }
    }

    const matchTarget = t.matchIp || t.host;
    trunkLines.push(`[${epName}-identify]`);
    trunkLines.push("type=identify");
    trunkLines.push(`endpoint=${epName}`);
    trunkLines.push(`match=${matchTarget}`);
    trunkLines.push("");
  }

  // ---------------------------------------------------------------------------
  // 5. Deterministic extensions_inbound.conf ([from-trunk])
  // ---------------------------------------------------------------------------
  const activeInbound = inboundRoutes
    .filter((r) => r.enabled)
    .sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));

  const inboundLines: string[] = [
    "; Managed deterministically by GTA PBX — Inbound DID Routes",
    "[from-trunk]",
  ];

  const seenExactDids = new Set<string>();
  let catchAllRoute: ProvisionableInboundRoute | null = null;

  for (const r of activeInbound) {
    if (r.didPattern === "ANY") {
      if (!catchAllRoute) catchAllRoute = r;
      continue;
    }
    if (seenExactDids.has(r.didPattern)) continue;
    seenExactDids.add(r.didPattern);

    inboundLines.push(`; Route: ${r.name} (priority ${r.priority})`);
    inboundLines.push(`exten => ${r.didPattern},1,NoOp(Inbound DID ${r.didPattern} matched route ${r.name})`);
    inboundLines.push(
      ...renderDestinationStep(r.destinationType, r.destinationValue, "primary", true),
    );
    if (r.destinationType === "EXTENSION") {
      inboundLines.push(...renderDestinationStep(r.fallbackType, r.fallbackValue, "fallback", false));
      inboundLines.push(" same => n,Hangup()");
    }
    inboundLines.push("");
  }

  if (catchAllRoute) {
    inboundLines.push(`; Catch-all fallback route: ${catchAllRoute.name}`);
    inboundLines.push(`exten => _X.,1,NoOp(Inbound fallback route ${catchAllRoute.name} for DID \${EXTEN})`);
    inboundLines.push(
      ...renderDestinationStep(
        catchAllRoute.destinationType,
        catchAllRoute.destinationValue,
        "primary",
        true,
      ),
    );
    if (catchAllRoute.destinationType === "EXTENSION") {
      inboundLines.push(
        ...renderDestinationStep(
          catchAllRoute.fallbackType,
          catchAllRoute.fallbackValue,
          "fallback",
          false,
        ),
      );
      inboundLines.push(" same => n,Hangup()");
    }
  } else {
    inboundLines.push("exten => _.,1,NoOp(Denied unmapped inbound DID ${EXTEN})");
    inboundLines.push(" same => n,Hangup(21)");
  }
  inboundLines.push("");

  // ---------------------------------------------------------------------------
  // 6. Deterministic extensions_outbound.conf (Permission-isolated contexts + fraud caps)
  // ---------------------------------------------------------------------------
  const fraudPolicy = opts.fraudPolicy ?? {
    maxConcurrentOutbound: 5,
    blockInternationalDefault: true,
  };
  const activeOutbound = outboundRoutes
    .filter((r) => r.enabled)
    .filter((r) => !(fraudPolicy.blockInternationalDefault && r.requiredPermission === "INTERNATIONAL"))
    .sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));

  const outboundLines: string[] = [
    "; Managed deterministically by GTA PBX — Outbound Permission Contexts",
    `; Fraud controls: maxConcurrentOutbound=${fraudPolicy.maxConcurrentOutbound}, blockInternationalDefault=${fraudPolicy.blockInternationalDefault}`,
    "",
  ];

  for (const r of activeOutbound) {
    const primaryTrunk = trunkById.get(r.primaryTrunkId);
    const secondaryTrunk = r.secondaryTrunkId ? trunkById.get(r.secondaryTrunkId) : undefined;
    if (!primaryTrunk || !primaryTrunk.enabled) continue;

    const cleanPat = r.pattern.trim().toUpperCase();
    const extenPattern = /[XZN.]/.test(cleanPat) ? `_${cleanPat}` : cleanPat;
    const ctxName = `out-route-${r.priority}-${r.id.slice(0, 8)}`;

    outboundLines.push(`; Route: ${r.name} (priority ${r.priority}, requires ${r.requiredPermission})`);
    outboundLines.push(`[${ctxName}]`);
    outboundLines.push(`exten => ${extenPattern},1,NoOp(Outbound route ${r.name} from \${CALLERID(num)} to \${EXTEN})`);
    // Global company-wide outbound concurrency toll-fraud cap
    outboundLines.push(" same => n,Set(GROUP(company)=company_outbound)");
    outboundLines.push(
      ` same => n,GotoIf(\$[\${GROUP_COUNT(company_outbound@company)} > ${fraudPolicy.maxConcurrentOutbound}]?fraud_cap)`,
    );
    const normExpr =
      r.stripDigits > 0 ? `${r.prependDigits}\${EXTEN:${r.stripDigits}}` : `${r.prependDigits}\${EXTEN}`;
    outboundLines.push(` same => n,Set(NORM_NUM=${normExpr})`);

    const effectiveCid =
      r.callerIdOverride ||
      (primaryTrunk.callerIdPolicy === "FORCE_TRUNK" || primaryTrunk.callerIdPolicy === "TRUNK_DEFAULT"
        ? primaryTrunk.outboundCallerId
        : null);
    if (effectiveCid) {
      outboundLines.push(` same => n,Set(CALLERID(num)=${effectiveCid})`);
    }

    outboundLines.push(` same => n,Set(GROUP()=trunk_${primaryTrunk.slug})`);
    outboundLines.push(
      ` same => n,GotoIf(\$[\${GROUP_COUNT(trunk_${primaryTrunk.slug})} > ${primaryTrunk.maxChannels}]?primary_fail)`,
    );
    outboundLines.push(` same => n,Dial(PJSIP/\${NORM_NUM}@trunk-${primaryTrunk.slug},30)`);
    outboundLines.push(` same => n,GotoIf(\$["\${DIALSTATUS}" = "ANSWER"]?done)`);
    outboundLines.push(" same => n(primary_fail),NoOp(Primary trunk finished with ${DIALSTATUS})");

    if (secondaryTrunk && secondaryTrunk.enabled) {
      outboundLines.push(` same => n,Set(GROUP()=trunk_${secondaryTrunk.slug})`);
      outboundLines.push(
        ` same => n,GotoIf(\$[\${GROUP_COUNT(trunk_${secondaryTrunk.slug})} > ${secondaryTrunk.maxChannels}]?done)`,
      );
      outboundLines.push(` same => n,Dial(PJSIP/\${NORM_NUM}@trunk-${secondaryTrunk.slug},30)`);
    }

    outboundLines.push(" same => n(done),Hangup()");
    outboundLines.push(" same => n(fraud_cap),NoOp(Blocked outbound call: company concurrency limit exceeded)");
    outboundLines.push(" same => n,Hangup(34)");
    outboundLines.push("");
  }

  const permLevels: OutboundPermissionLevel[] = [
    "INTERNAL_ONLY",
    "LOCAL",
    "NATIONAL",
    "INTERNATIONAL",
  ];

  for (const level of permLevels) {
    outboundLines.push(`[from-internal-${level}]`);
    outboundLines.push("include => from-internal-local-only");
    for (const r of activeOutbound) {
      const primaryTrunk = trunkById.get(r.primaryTrunkId);
      if (!primaryTrunk || !primaryTrunk.enabled) continue;
      if (PERMISSION_RANK[level] >= PERMISSION_RANK[r.requiredPermission]) {
        outboundLines.push(`include => out-route-${r.priority}-${r.id.slice(0, 8)}`);
      }
    }
    outboundLines.push("include => from-internal-deny");
    outboundLines.push("");
  }

  outboundLines.push("[from-internal-local-only]");
  outboundLines.push("#include generated/extensions_internal.conf");
  outboundLines.push("exten => *97,1,Goto(from-internal,*97,1)");
  outboundLines.push("exten => *98,1,Goto(from-internal,*98,1)");
  outboundLines.push("exten => *43,1,Goto(from-internal,*43,1)");
  outboundLines.push("exten => *65,1,Goto(from-internal,*65,1)");
  outboundLines.push("");
  outboundLines.push("[from-internal-deny]");
  outboundLines.push("exten => _X.,1,NoOp(Blocked unauthorized destination ${EXTEN} from ${CALLERID(num)})");
  outboundLines.push(" same => n,Playback(ss-noservice)");
  outboundLines.push(" same => n,Hangup(21)");
  outboundLines.push("");

  // ---------------------------------------------------------------------------
  // 7. Deterministic extensions_ivr.conf
  // ---------------------------------------------------------------------------
  const ivrLines: string[] = [
    "; Managed deterministically by GTA PBX — IVR Menus",
    "",
  ];
  const sortedIvrs = [...ivrMenus]
    .filter((i) => i.enabled)
    .sort((a, b) => a.slug.localeCompare(b.slug));

  for (const ivr of sortedIvrs) {
    const asset = ivr.greetingAssetId ? audioById.get(ivr.greetingAssetId) : undefined;
    const promptSound = asset
      ? `custom/${asset.storageKey}`
      : ivr.builtInPrompt || "beep";

    ivrLines.push(`; --- IVR Menu: ${ivr.name} ---`);
    ivrLines.push(`[ivr-${ivr.slug}]`);
    ivrLines.push(`exten => s,1,NoOp(Entering IVR ${ivr.slug})`);
    ivrLines.push(" same => n,Answer()");
    ivrLines.push(" same => n,Wait(0.3)");
    ivrLines.push(" same => n,Set(IVR_TRIES=0)");
    ivrLines.push(` same => n(prompt),Background(${promptSound})`);
    ivrLines.push(` same => n,WaitExten(${ivr.timeoutSeconds})`);
    ivrLines.push("");

    const sortedOpts = [...ivr.options].sort((a, b) => a.digit.localeCompare(b.digit));
    for (const opt of sortedOpts) {
      ivrLines.push(`exten => ${opt.digit},1,NoOp(IVR ${ivr.slug} selected digit ${opt.digit}: ${opt.label})`);
      ivrLines.push(
        ...renderDestinationStep(opt.destinationType, opt.destinationValue, `opt_${opt.digit}`, false),
      );
      ivrLines.push("");
    }

    // Invalid selection handler
    ivrLines.push(`exten => i,1,NoOp(IVR ${ivr.slug} invalid DTMF)`);
    ivrLines.push(" same => n,Set(IVR_TRIES=$[${IVR_TRIES} + 1])");
    ivrLines.push(` same => n,GotoIf(\$[\${IVR_TRIES} <= ${ivr.maxRetries}]?retry_i:invalid_final)`);
    ivrLines.push(" same => n(retry_i),Playback(pbx-invalid)");
    ivrLines.push(" same => n,Goto(s,prompt)");
    ivrLines.push(
      ...renderDestinationStep(ivr.invalidDestType, ivr.invalidDestValue, "invalid_final", false),
    );
    ivrLines.push("");

    // Timeout handler
    ivrLines.push(`exten => t,1,NoOp(IVR ${ivr.slug} input timeout)`);
    ivrLines.push(" same => n,Set(IVR_TRIES=$[${IVR_TRIES} + 1])");
    ivrLines.push(` same => n,GotoIf(\$[\${IVR_TRIES} <= ${ivr.maxRetries}]?retry_t:timeout_final)`);
    ivrLines.push(" same => n(retry_t),Goto(s,prompt)");
    ivrLines.push(
      ...renderDestinationStep(ivr.timeoutDestType, ivr.timeoutDestValue, "timeout_final", false),
    );
    ivrLines.push("");
  }

  // ---------------------------------------------------------------------------
  // 8. Deterministic extensions_ringgroups.conf
  // ---------------------------------------------------------------------------
  const rgLines: string[] = [
    "; Managed deterministically by GTA PBX — Ring Groups",
    "",
  ];
  const sortedRgs = [...ringGroups]
    .filter((rg) => rg.enabled)
    .sort((a, b) => a.slug.localeCompare(b.slug));

  for (const rg of sortedRgs) {
    rgLines.push(`; --- Ring Group: ${rg.name} (${rg.strategy}) ---`);
    rgLines.push(`[ringgroup-${rg.slug}]`);
    rgLines.push(`exten => s,1,NoOp(Entering Ring Group ${rg.slug} strategy=${rg.strategy})`);

    if (rg.strategy === "RINGALL") {
      rgLines.push(" same => n,Set(RG_TARGETS=)");
      for (let i = 0; i < rg.members.length; i++) {
        const m = rg.members[i];
        rgLines.push(` same => n,Set(M_CONTACT=\${PJSIP_DIAL_CONTACTS(${m})})`);
        rgLines.push(
          ` same => n,ExecIf(\$["\${M_CONTACT}" != ""]?Set(RG_TARGETS=\${IF(\$["\${RG_TARGETS}" = ""]?\${M_CONTACT}:\${RG_TARGETS}&\${M_CONTACT})}))`,
        );
      }
      rgLines.push(` same => n,GotoIf(\$["\${RG_TARGETS}" = ""]?fallback)`);
      rgLines.push(` same => n,Dial(\${RG_TARGETS},${rg.ringTimeoutSeconds})`);
      rgLines.push(` same => n,GotoIf(\$["\${DIALSTATUS}" = "ANSWER"]?done:fallback)`);
    } else {
      // HUNT or MEMORYHUNT: dial each member sequentially
      const perMemberTimeout = Math.max(
        5,
        Math.floor(rg.ringTimeoutSeconds / Math.max(1, rg.members.length)),
      );
      if (rg.strategy === "MEMORYHUNT" && rg.members.length > 1) {
        rgLines.push(` same => n,Set(MEM_IDX=\${IF(\${DB_EXISTS(gta_rg/${rg.slug})}?\${DB(gta_rg/${rg.slug})}:0)})`);
        rgLines.push(` same => n,Set(DB(gta_rg/${rg.slug})=\$[(\${MEM_IDX} + 1) % ${rg.members.length}])`);
        for (let i = 0; i < rg.members.length; i++) {
          rgLines.push(` same => n,GotoIf(\$[\${MEM_IDX} = ${i}]?hunt_${i})`);
        }
      }
      for (let i = 0; i < rg.members.length; i++) {
        const m = rg.members[i];
        rgLines.push(` same => n(hunt_${i}),Set(M_CONTACT=\${PJSIP_DIAL_CONTACTS(${m})})`);
        rgLines.push(` same => n,GotoIf(\$["\${M_CONTACT}" = ""]?hunt_${i}_next)`);
        rgLines.push(` same => n,Dial(\${M_CONTACT},${perMemberTimeout})`);
        rgLines.push(` same => n,GotoIf(\$["\${DIALSTATUS}" = "ANSWER"]?done)`);
        rgLines.push(` same => n(hunt_${i}_next),NoOp(Member ${m} finished with \${DIALSTATUS})`);
      }
      rgLines.push(" same => n,Goto(fallback)");
    }

    rgLines.push(
      ...renderDestinationStep(rg.fallbackType, rg.fallbackValue, "fallback", false),
    );
    rgLines.push(" same => n(done),Hangup()");
    rgLines.push("");
  }

  // ---------------------------------------------------------------------------
  // 9. Deterministic queues_generated.conf & extensions_queues.conf
  // ---------------------------------------------------------------------------
  const qConfLines: string[] = [
    "; Managed deterministically by GTA PBX — Call Queues",
    "",
  ];
  const qDialLines: string[] = [
    "; Managed deterministically by GTA PBX — Queue Dialplan Entrypoints",
    "",
  ];

  const sortedQueues = [...queues]
    .filter((q) => q.enabled)
    .sort((a, b) => a.slug.localeCompare(b.slug));

  for (const q of sortedQueues) {
    qConfLines.push(`; --- Queue: ${q.name} ---`);
    qConfLines.push(`[q-${q.slug}]`);
    qConfLines.push(`strategy=${q.strategy.toLowerCase()}`);
    qConfLines.push(`timeout=${q.timeoutSeconds}`);
    qConfLines.push("retry=2");
    qConfLines.push(`maxlen=${q.maxCallers}`);
    qConfLines.push(`wrapuptime=${q.wrapupTimeSeconds}`);
    qConfLines.push(`joinempty=${q.joinEmpty ? "yes" : "unavailable,invalid,unknown,paused"}`);
    qConfLines.push(`leavewhenempty=${q.joinEmpty ? "no" : "unavailable,invalid,unknown,paused"}`);
    qConfLines.push("ringinuse=no");
    qConfLines.push("autofill=yes");

    const sortedMembers = [...q.members].sort(
      (a, b) => a.penalty - b.penalty || a.extensionNumber.localeCompare(b.extensionNumber),
    );
    for (const m of sortedMembers) {
      if (m.paused) continue;
      qConfLines.push(
        `member => PJSIP/${m.extensionNumber},${m.penalty},,PJSIP/${m.extensionNumber}`,
      );
    }
    qConfLines.push("");

    qDialLines.push(`; --- Queue Entrypoint: ${q.name} ---`);
    qDialLines.push(`[queue-${q.slug}]`);
    qDialLines.push(`exten => s,1,NoOp(Entering Queue q-${q.slug} maxWait=${q.maxWaitSeconds}s)`);
    qDialLines.push(" same => n,Answer()");
    qDialLines.push(` same => n,Queue(q-${q.slug},t,,,${q.maxWaitSeconds})`);
    qDialLines.push(" same => n,NoOp(Queue exited with QUEUESTATUS=${QUEUESTATUS})");
    qDialLines.push(
      ` same => n,GotoIf(\$["\${QUEUESTATUS}" = "TIMEOUT" | "\${QUEUESTATUS}" = "FULL" | "\${QUEUESTATUS}" = "JOINEMPTY" | "\${QUEUESTATUS}" = "LEAVEEMPTY" | "\${QUEUESTATUS}" = "JOINUNAVAIL" | "\${QUEUESTATUS}" = "LEAVEUNAVAIL"]?overflow:done)`,
    );
    qDialLines.push(
      ...renderDestinationStep(q.overflowType, q.overflowValue, "overflow", false),
    );
    qDialLines.push(" same => n(done),Hangup()");
    qDialLines.push("");
  }

  // ---------------------------------------------------------------------------
  // 10. Deterministic extensions_schedules.conf (Timezone & DST-aware GotoIfTime)
  // ---------------------------------------------------------------------------
  const schedLines: string[] = [
    "; Managed deterministically by GTA PBX — Timezone-Aware Business Schedules",
    "",
  ];
  const sortedSchedules = [...schedules]
    .filter((s) => s.enabled)
    .sort((a, b) => a.slug.localeCompare(b.slug));

  for (const s of sortedSchedules) {
    schedLines.push(`; --- Schedule: ${s.name} (${s.timezone}) ---`);
    schedLines.push(`[schedule-${s.slug}]`);
    schedLines.push(`exten => s,1,NoOp(Evaluating schedule ${s.slug} in ${s.timezone})`);

    // Holidays take precedence over regular business hours
    const sortedHolidays = [...s.holidays].sort((a, b) => a.date.localeCompare(b.date));
    for (const h of sortedHolidays) {
      const expr = formatHolidayGotoIfTime(h, s.timezone);
      schedLines.push(` same => n,GotoIfTime(${expr}?closed) ; Holiday: ${h.name}`);
    }

    const sortedWindows = [...s.windows].sort(
      (a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime),
    );
    for (const w of sortedWindows) {
      const expr = formatWindowGotoIfTime(w, s.timezone);
      schedLines.push(` same => n,GotoIfTime(${expr}?open)`);
    }

    schedLines.push(` same => n(closed),NoOp(Schedule ${s.slug} evaluated CLOSED)`);
    schedLines.push(...renderDestinationStep(s.closedDestType, s.closedDestValue, "closed_dest", false));
    schedLines.push(" same => n,Hangup()");
    schedLines.push(` same => n(open),NoOp(Schedule ${s.slug} evaluated OPEN)`);
    schedLines.push(...renderDestinationStep(s.openDestType, s.openDestValue, "open_dest", false));
    schedLines.push(" same => n,Hangup()");
    schedLines.push("");
  }

  const files: Record<ManagedAsteriskFile, string> = {
    "pjsip_endpoints.conf": pjsipLines.join("\n"),
    "extensions_internal.conf": dialplanLines.join("\n"),
    "voicemail_boxes.conf": vmLines.join("\n"),
    "pjsip_trunks.conf": trunkLines.join("\n"),
    "extensions_inbound.conf": inboundLines.join("\n"),
    "extensions_outbound.conf": outboundLines.join("\n"),
    "extensions_ivr.conf": ivrLines.join("\n"),
    "extensions_ringgroups.conf": rgLines.join("\n"),
    "queues_generated.conf": qConfLines.join("\n"),
    "extensions_queues.conf": qDialLines.join("\n"),
    "extensions_schedules.conf": schedLines.join("\n"),
  };

  const manifest: Record<string, string> = {};
  for (const [k, v] of Object.entries(files)) {
    manifest[k] = sha256(v);
  }

  const configHash = sha256(
    Object.entries(manifest)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}:${v}`)
      .join("\n"),
  );

  return {
    valid: true,
    errors: [],
    bundle: {
      files,
      manifest,
      configHash,
      enabledNumbers: enabledSorted.map((e) => e.number),
      enabledWebrtcEndpoints,
      enabledTrunkEndpoints,
      expectedAuths,
    },
  };
}
