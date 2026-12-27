export type RoleName = "ADMIN" | "MANAGER" | "AGENT" | "AUDITOR";

export type Permission =
  | "overview:read"
  | "health:read"
  | "health:read:basic"
  | "settings:read"
  | "settings:write"
  | "users:read"
  | "users:write"
  | "audit:read"
  | "pbx:read"
  | "pbx:write"
  | "calls:read:all"
  | "calls:read:own"
  | "voicemail:read:all"
  | "voicemail:read:own"
  | "recordings:read:all"
  | "recordings:read:own"
  | "recordings:write"
  | "retention:read"
  | "retention:write"
  | "reports:read"
  | "softphone:use"
  | "ops:read"
  | "ops:write";

const ROLE_PERMISSIONS: Record<RoleName, readonly Permission[]> = {
  ADMIN: [
    "overview:read",
    "health:read",
    "health:read:basic",
    "settings:read",
    "settings:write",
    "users:read",
    "users:write",
    "audit:read",
    "pbx:read",
    "pbx:write",
    "calls:read:all",
    "calls:read:own",
    "voicemail:read:all",
    "voicemail:read:own",
    "recordings:read:all",
    "recordings:read:own",
    "recordings:write",
    "retention:read",
    "retention:write",
    "reports:read",
    "softphone:use",
    "ops:read",
    "ops:write",
  ],
  MANAGER: [
    "overview:read",
    "health:read",
    "health:read:basic",
    "settings:read",
    "audit:read",
    "pbx:read",
    "calls:read:all",
    "calls:read:own",
    "voicemail:read:all",
    "voicemail:read:own",
    "recordings:read:all",
    "recordings:read:own",
    "retention:read",
    "reports:read",
    "softphone:use",
    "ops:read",
  ],
  AGENT: [
    "overview:read",
    "health:read:basic",
    "calls:read:own",
    "voicemail:read:own",
    "recordings:read:own",
    "reports:read",
    "softphone:use",
  ],
  AUDITOR: [
    "overview:read",
    "health:read",
    "health:read:basic",
    "settings:read",
    "users:read",
    "audit:read",
    "pbx:read",
    "calls:read:all",
    "recordings:read:all",
    "retention:read",
    "reports:read",
    "ops:read",
  ],
};

export const ROLE_DESCRIPTIONS: Record<
  RoleName,
  { label: string; summary: string; scope: string }
> = {
  ADMIN: {
    label: "Administrator",
    summary: "Full platform configuration, user/role administration, PBX provisioning, and security settings.",
    scope: "Full company access",
  },
  MANAGER: {
    label: "Manager",
    summary: "Operational visibility, call reports, health diagnostics, and audit review without system security mutations.",
    scope: "Scoped operations & reports",
  },
  AGENT: {
    label: "Agent",
    summary: "Personal call history, assigned extension status, and own voicemail mailbox access.",
    scope: "Own calls & mailbox only",
  },
  AUDITOR: {
    label: "Auditor",
    summary: "Read-only inspection of authorized configuration, users, system health, and compliance audit trails.",
    scope: "Read-only authorized records",
  },
};

export function getPermissionsForRole(role: RoleName): readonly Permission[] {
  return ROLE_PERMISSIONS[role] ?? [];
}

export function hasPermission(role: RoleName, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

export function hasAnyPermission(role: RoleName, permissions: readonly Permission[]): boolean {
  return permissions.some((p) => hasPermission(role, p));
}
