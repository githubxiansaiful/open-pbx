import { z } from "zod";
import { isValidTimeZone } from "./utils.ts";

export const roleSchema = z.enum(["ADMIN", "MANAGER", "AGENT", "AUDITOR"]);

export const loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address").max(254),
  password: z.string().min(1, "Password is required").max(256),
});

export const updateSettingsSchema = z.object({
  name: z.string().trim().min(2, "Company name must be at least 2 characters").max(120),
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .refine(isValidTimeZone, "Enter a valid IANA timezone (e.g., America/Toronto)"),
  recordingEnabled: z.boolean(),
  recordingConsentRequired: z.boolean(),
  recordingAnnouncementPrompt: z
    .string()
    .trim()
    .regex(/^[a-z0-9_/-]{1,48}$/)
    .nullable()
    .optional(),
  retentionDays: z.number().int().min(7, "Minimum retention is 7 days").max(3650, "Maximum retention is 3650 days"),
  sessionTtlHours: z.number().int().min(1, "Minimum session TTL is 1 hour").max(168, "Maximum session TTL is 168 hours"),
  version: z.number().int().min(1),
});

export const createUserSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address").max(254),
  displayName: z.string().trim().min(2, "Display name must be at least 2 characters").max(120),
  password: z
    .string()
    .min(12, "Password must be at least 12 characters")
    .max(128, "Password must be 128 characters or fewer"),
  role: roleSchema,
  extensionNumber: z
    .string()
    .trim()
    .regex(/^\d{2,6}$/, "Extension must be 2–6 digits")
    .optional()
    .or(z.literal("")),
});

export const updateUserSchema = z.object({
  displayName: z.string().trim().min(2).max(120).optional(),
  role: roleSchema.optional(),
  isActive: z.boolean().optional(),
  extensionNumber: z
    .string()
    .trim()
    .regex(/^\d{2,6}$/, "Extension must be 2–6 digits")
    .nullable()
    .optional()
    .or(z.literal("")),
});

export const outboundPermissionSchema = z.enum([
  "INTERNAL_ONLY",
  "LOCAL",
  "NATIONAL",
  "INTERNATIONAL",
]);

const safeAsteriskLabel = z
  .string()
  .trim()
  .min(1, "Name is required")
  .max(64, "Must be 64 characters or fewer")
  .regex(
    /^[A-Za-z0-9 ._'-]+$/,
    "Only letters, numbers, spaces, periods, hyphens, and apostrophes are allowed (no dialplan expressions or special symbols)",
  );

export const createExtensionSchema = z.object({
  number: z
    .string()
    .trim()
    .regex(/^[1-9]\d{2,5}$/, "Extension number must be 3–6 digits without a leading zero"),
  displayName: safeAsteriskLabel,
  callerIdName: safeAsteriskLabel.optional(),
  callerIdNumber: z
    .string()
    .trim()
    .regex(/^[1-9]\d{2,5}$/, "Caller ID number must be 3–6 digits")
    .optional(),
  voicemailEnabled: z.boolean().default(true),
  voicemailPin: z
    .string()
    .trim()
    .regex(/^\d{4,8}$/, "Voicemail PIN must be 4–8 digits")
    .optional()
    .or(z.literal("")),
  outboundPermission: outboundPermissionSchema.default("INTERNAL_ONLY"),
  maxContacts: z.number().int().min(1).max(5).default(2),
  webrtcEnabled: z.boolean().default(true),
  enabled: z.boolean().default(true),
});

export const updateExtensionSchema = z.object({
  displayName: safeAsteriskLabel.optional(),
  callerIdName: safeAsteriskLabel.optional(),
  callerIdNumber: z
    .string()
    .trim()
    .regex(/^[1-9]\d{2,5}$/, "Caller ID number must be 3–6 digits")
    .optional(),
  voicemailEnabled: z.boolean().optional(),
  voicemailPin: z
    .string()
    .trim()
    .regex(/^\d{4,8}$/, "Voicemail PIN must be 4–8 digits")
    .optional()
    .or(z.literal("")),
  outboundPermission: outboundPermissionSchema.optional(),
  maxContacts: z.number().int().min(1).max(5).optional(),
  webrtcEnabled: z.boolean().optional(),
  enabled: z.boolean().optional(),
  version: z.number().int().min(1),
});

export const rotateExtensionSecretSchema = z.object({
  scope: z.enum(["sip", "webrtc"]).default("sip"),
  applyNow: z.boolean().default(true),
});

export const rollbackConfigSchema = z.object({
  targetRevisionId: z.string().uuid("A valid revision UUID is required"),
});

export const trunkProviderTypeSchema = z.enum([
  "SIMULATED_LOCAL",
  "SIP_REGISTER",
  "SIP_IP_AUTH",
]);

export const callerIdPolicySchema = z.enum([
  "FORCE_TRUNK",
  "TRUNK_DEFAULT",
  "EXTENSION_CID",
]);

export const routeDestinationTypeSchema = z.enum([
  "EXTENSION",
  "VOICEMAIL",
  "HANGUP",
  "IVR",
  "RING_GROUP",
  "QUEUE",
  "SCHEDULE",
]);

export const ringStrategySchema = z.enum(["RINGALL", "HUNT", "MEMORYHUNT"]);

export const queueStrategySchema = z.enum([
  "RINGALL",
  "LEASTRECENT",
  "FEWESTCALLS",
  "RRMEMORY",
  "LINEAR",
]);

const safeSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_-]{3,24}$/, "Slug must be 3–24 lowercase letters, digits, hyphens, or underscores");

const safeDestValueSchema = z
  .string()
  .trim()
  .max(64)
  .regex(/^[A-Za-z0-9_-]{0,64}$/, "Destination identifier contains invalid characters");

export const createTrunkSchema = z.object({
  name: safeAsteriskLabel,
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9_-]{3,24}$/, "Slug must be 3–24 lowercase letters, digits, hyphens, or underscores"),
  providerType: trunkProviderTypeSchema.default("SIMULATED_LOCAL"),
  host: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9.-]{1,128}$/, "Enter a valid hostname or IP address"),
  port: z.number().int().min(1).max(65535).default(5080),
  transport: z.enum(["udp", "tcp"]).default("udp"),
  username: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._-]{3,64}$/, "Username must be 3–64 safe characters")
    .optional()
    .or(z.literal("")),
  secret: z
    .string()
    .min(12, "Trunk secret must be at least 12 characters")
    .max(64)
    .regex(/^[^\r\n;[\]$(){}"\\=]+$/, "Trunk secret contains unsafe characters")
    .optional()
    .or(z.literal("")),
  fromDomain: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9.-]{1,128}$/)
    .optional()
    .or(z.literal("")),
  outboundCallerId: z
    .string()
    .trim()
    .regex(/^\d{3,20}$/, "Caller ID must be 3–20 digits")
    .optional()
    .or(z.literal("")),
  callerIdPolicy: callerIdPolicySchema.default("FORCE_TRUNK"),
  matchIp: z
    .string()
    .trim()
    .regex(/^[0-9a-fA-F.:/]{3,64}$/, "Enter a valid IP or CIDR")
    .optional()
    .or(z.literal("")),
  maxChannels: z.number().int().min(1).max(500).default(5),
  enabled: z.boolean().default(true),
});

export const updateTrunkSchema = createTrunkSchema
  .omit({ slug: true })
  .partial()
  .extend({
    version: z.number().int().min(1),
  });

export const createInboundRouteSchema = z.object({
  name: safeAsteriskLabel,
  didPattern: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^(ANY|\d{3,20})$/, "DID must be 3–20 digits or ANY for catch-all"),
  trunkId: z.string().uuid().nullable().optional(),
  priority: z.number().int().min(1).max(9999).default(100),
  destinationType: routeDestinationTypeSchema.default("EXTENSION"),
  destinationValue: safeDestValueSchema,
  fallbackType: routeDestinationTypeSchema.default("VOICEMAIL"),
  fallbackValue: safeDestValueSchema.nullable().optional(),
  enabled: z.boolean().default(true),
});

export const updateInboundRouteSchema = createInboundRouteSchema.partial().extend({
  version: z.number().int().min(1),
});

export const createOutboundRouteSchema = z.object({
  name: safeAsteriskLabel,
  priority: z.number().int().min(1).max(9999).default(100),
  pattern: z
    .string()
    .trim()
    .toUpperCase()
    .regex(
      /^[0-9XZN]{2,32}\.?$/,
      "Pattern may contain only digits, X (0-9), Z (1-9), N (2-9), and optional trailing dot",
    ),
  stripDigits: z.number().int().min(0).max(15).default(0),
  prependDigits: z
    .string()
    .trim()
    .regex(/^\d{0,16}$/, "Prepend must be digits only")
    .default(""),
  requiredPermission: outboundPermissionSchema.default("LOCAL"),
  callerIdOverride: z
    .string()
    .trim()
    .regex(/^\d{3,20}$/, "Caller ID override must be 3–20 digits")
    .nullable()
    .optional()
    .or(z.literal("")),
  primaryTrunkId: z.string().uuid("Select a valid primary trunk"),
  secondaryTrunkId: z.string().uuid().nullable().optional(),
  enabled: z.boolean().default(true),
});

export const updateOutboundRouteSchema = createOutboundRouteSchema.partial().extend({
  version: z.number().int().min(1),
});

export const simulateRouteSchema = z.object({
  extensionNumber: z.string().trim().regex(/^[1-9]\d{2,5}$/),
  dialedNumber: z.string().trim().regex(/^\d{2,25}$/, "Enter digits only"),
});

export const ivrOptionSchema = z.object({
  digit: z.string().trim().regex(/^[0-9*#]$/, "Digit must be 0–9, *, or #"),
  label: safeAsteriskLabel,
  destinationType: routeDestinationTypeSchema,
  destinationValue: safeDestValueSchema,
});

export const BUILT_IN_PROMPTS = [
  "beep",
  "demo-congrats",
  "vm-intro",
  "pbx-invalid",
  "silence/1",
] as const;

export const createIvrSchema = z.object({
  name: safeAsteriskLabel,
  slug: safeSlugSchema,
  greetingAssetId: z.string().uuid().nullable().optional(),
  builtInPrompt: z.enum(BUILT_IN_PROMPTS).nullable().optional(),
  timeoutSeconds: z.number().int().min(2).max(30).default(5),
  maxRetries: z.number().int().min(0).max(5).default(2),
  invalidDestType: routeDestinationTypeSchema.default("HANGUP"),
  invalidDestValue: safeDestValueSchema.default("hangup"),
  timeoutDestType: routeDestinationTypeSchema.default("HANGUP"),
  timeoutDestValue: safeDestValueSchema.default("hangup"),
  options: z.array(ivrOptionSchema).max(12).default([]),
  enabled: z.boolean().default(true),
});

export const updateIvrSchema = createIvrSchema
  .omit({ slug: true })
  .partial()
  .extend({ version: z.number().int().min(1) });

export const createRingGroupSchema = z.object({
  name: safeAsteriskLabel,
  slug: safeSlugSchema,
  strategy: ringStrategySchema.default("RINGALL"),
  ringTimeoutSeconds: z.number().int().min(5).max(120).default(15),
  members: z
    .array(z.string().trim().regex(/^[1-9]\d{2,5}$/, "Enter valid extension numbers"))
    .min(1, "Select at least one member extension")
    .max(25),
  fallbackType: routeDestinationTypeSchema.default("VOICEMAIL"),
  fallbackValue: safeDestValueSchema.nullable().optional(),
  enabled: z.boolean().default(true),
});

export const updateRingGroupSchema = createRingGroupSchema
  .omit({ slug: true })
  .partial()
  .extend({ version: z.number().int().min(1) });

export const queueMemberSchema = z.object({
  extensionNumber: z.string().trim().regex(/^[1-9]\d{2,5}$/),
  penalty: z.number().int().min(0).max(20).default(0),
  paused: z.boolean().default(false),
});

export const createQueueSchema = z.object({
  name: safeAsteriskLabel,
  slug: safeSlugSchema,
  strategy: queueStrategySchema.default("RINGALL"),
  timeoutSeconds: z.number().int().min(5).max(120).default(15),
  maxWaitSeconds: z.number().int().min(3).max(600).default(30),
  maxCallers: z.number().int().min(0).max(200).default(10),
  wrapupTimeSeconds: z.number().int().min(0).max(120).default(0),
  joinEmpty: z.boolean().default(false),
  members: z.array(queueMemberSchema).max(50).default([]),
  overflowType: routeDestinationTypeSchema.default("VOICEMAIL"),
  overflowValue: safeDestValueSchema.nullable().optional(),
  enabled: z.boolean().default(true),
});

export const updateQueueSchema = createQueueSchema
  .omit({ slug: true })
  .partial()
  .extend({ version: z.number().int().min(1) });

const hhmmSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):([0-5]\d)$/, "Use 24-hour HH:MM format");

export const scheduleWindowSchema = z
  .object({
    dayOfWeek: z.number().int().min(0).max(6),
    startTime: hhmmSchema,
    endTime: hhmmSchema,
  })
  .refine((w) => w.endTime > w.startTime, "End time must be after start time");

export const scheduleHolidaySchema = z
  .object({
    name: safeAsteriskLabel,
    date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format"),
    allDay: z.boolean().default(true),
    startTime: hhmmSchema.nullable().optional(),
    endTime: hhmmSchema.nullable().optional(),
  })
  .refine(
    (h) => h.allDay || (Boolean(h.startTime) && Boolean(h.endTime) && h.endTime! > h.startTime!),
    "Partial-day holidays require start and end times (end after start)",
  );

export const createScheduleSchema = z.object({
  name: safeAsteriskLabel,
  slug: safeSlugSchema,
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .refine(isValidTimeZone, "Enter a valid IANA timezone (e.g., America/Toronto)")
    .default("America/Toronto"),
  openDestType: routeDestinationTypeSchema,
  openDestValue: safeDestValueSchema,
  closedDestType: routeDestinationTypeSchema,
  closedDestValue: safeDestValueSchema,
  windows: z.array(scheduleWindowSchema).max(35).default([]),
  holidays: z.array(scheduleHolidaySchema).max(60).default([]),
  enabled: z.boolean().default(true),
});

export const updateScheduleSchema = createScheduleSchema
  .omit({ slug: true })
  .partial()
  .extend({ version: z.number().int().min(1) });

export const simulateScheduleSchema = z.object({
  scheduleId: z.string().uuid(),
  timestampIso: z.string().datetime({ offset: true }),
});

export const retentionJobSchema = z.object({
  mode: z.enum(["DRY_RUN", "EXECUTE"]),
  retentionDays: z.number().int().min(0).max(3650).optional(),
});

export const updateVoicemailSchema = z.object({
  isListened: z.boolean(),
});

export const updateOpsPolicySchema = z.object({
  storageQuotaMb: z.number().int().min(64).max(1_048_576),
  maxConcurrentOutbound: z.number().int().min(1).max(200),
  maxOutboundPerHour: z.number().int().min(1).max(5000),
  blockInternationalDefault: z.boolean(),
  version: z.number().int().min(1),
});

export const createBackupSchema = z.object({
  notes: z.string().trim().max(255).optional(),
});
