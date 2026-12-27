export type OutboundPermissionLevel =
  | "INTERNAL_ONLY"
  | "LOCAL"
  | "NATIONAL"
  | "INTERNATIONAL";

export type RouteDestinationKind =
  | "EXTENSION"
  | "VOICEMAIL"
  | "HANGUP"
  | "IVR"
  | "RING_GROUP"
  | "QUEUE"
  | "SCHEDULE";

export const PERMISSION_RANK: Record<OutboundPermissionLevel, number> = {
  INTERNAL_ONLY: 0,
  LOCAL: 1,
  NATIONAL: 2,
  INTERNATIONAL: 3,
};

export function hasOutboundPermission(
  extensionPermission: OutboundPermissionLevel,
  requiredPermission: OutboundPermissionLevel,
): boolean {
  return PERMISSION_RANK[extensionPermission] >= PERMISSION_RANK[requiredPermission];
}

/**
 * Matches an Asterisk-style allowlisted dial pattern (digits + X [0-9], Z [1-9], N [2-9], trailing .)
 * deterministically without arbitrary regex execution.
 */
export function matchDialPattern(pattern: string, dialedNumber: string): boolean {
  const cleanPattern = pattern.trim().toUpperCase();
  const cleanDialed = dialedNumber.trim();
  if (!/^[0-9XZN]+\.?$/.test(cleanPattern) || !/^\d+$/.test(cleanDialed)) {
    return false;
  }

  let regexStr = "^";
  for (let i = 0; i < cleanPattern.length; i++) {
    const ch = cleanPattern[i];
    if (ch >= "0" && ch <= "9") {
      regexStr += ch;
    } else if (ch === "X") {
      regexStr += "[0-9]";
    } else if (ch === "Z") {
      regexStr += "[1-9]";
    } else if (ch === "N") {
      regexStr += "[2-9]";
    } else if (ch === ".") {
      regexStr += "[0-9]+";
    }
  }
  regexStr += "$";
  return new RegExp(regexStr).test(cleanDialed);
}

export function normalizeDialedNumber(
  dialedNumber: string,
  stripDigits: number,
  prependDigits: string,
): string {
  const stripped = stripDigits > 0 ? dialedNumber.slice(stripDigits) : dialedNumber;
  return `${prependDigits}${stripped}`;
}

export interface EvaluableOutboundRoute {
  id: string;
  name: string;
  priority: number;
  pattern: string;
  stripDigits: number;
  prependDigits: string;
  requiredPermission: OutboundPermissionLevel;
  callerIdOverride: string | null;
  primaryTrunkSlug: string;
  primaryTrunkEnabled: boolean;
  secondaryTrunkSlug: string | null;
  secondaryTrunkEnabled: boolean;
  enabled: boolean;
}

export interface OutboundSimulationResult {
  allowed: boolean;
  matchedRouteId: string | null;
  matchedRouteName: string | null;
  normalizedNumber: string | null;
  trunkSequence: string[];
  reason: string;
}

export function evaluateOutboundRoute(
  extensionPermission: OutboundPermissionLevel,
  dialedNumber: string,
  routes: readonly EvaluableOutboundRoute[],
): OutboundSimulationResult {
  const sorted = [...routes]
    .filter((r) => r.enabled)
    .sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));

  let matchedButDenied: EvaluableOutboundRoute | null = null;

  for (const route of sorted) {
    if (!matchDialPattern(route.pattern, dialedNumber)) {
      continue;
    }

    if (!hasOutboundPermission(extensionPermission, route.requiredPermission)) {
      if (!matchedButDenied) matchedButDenied = route;
      continue;
    }

    const trunks: string[] = [];
    if (route.primaryTrunkEnabled) trunks.push(route.primaryTrunkSlug);
    if (route.secondaryTrunkSlug && route.secondaryTrunkEnabled) {
      trunks.push(route.secondaryTrunkSlug);
    }

    if (trunks.length === 0) {
      return {
        allowed: false,
        matchedRouteId: route.id,
        matchedRouteName: route.name,
        normalizedNumber: null,
        trunkSequence: [],
        reason: `Route '${route.name}' matched, but no enabled trunk is attached.`,
      };
    }

    return {
      allowed: true,
      matchedRouteId: route.id,
      matchedRouteName: route.name,
      normalizedNumber: normalizeDialedNumber(
        dialedNumber,
        route.stripDigits,
        route.prependDigits,
      ),
      trunkSequence: trunks,
      reason: `Matched '${route.name}' (priority ${route.priority}, pattern ${route.pattern}).`,
    };
  }

  if (matchedButDenied) {
    return {
      allowed: false,
      matchedRouteId: matchedButDenied.id,
      matchedRouteName: matchedButDenied.name,
      normalizedNumber: null,
      trunkSequence: [],
      reason: `Denied: extension permission (${extensionPermission}) is below route '${matchedButDenied.name}' requirement (${matchedButDenied.requiredPermission}).`,
    };
  }

  return {
    allowed: false,
    matchedRouteId: null,
    matchedRouteName: null,
    normalizedNumber: null,
    trunkSequence: [],
    reason: "Denied by default: dialed number does not match any allowlisted outbound route.",
  };
}

export interface EvaluableInboundRoute {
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

export function evaluateInboundRoute(
  did: string,
  trunkId: string | null,
  routes: readonly EvaluableInboundRoute[],
): EvaluableInboundRoute | null {
  const active = routes.filter((r) => r.enabled);
  const matchingTrunk = active.filter((r) => r.trunkId === null || r.trunkId === trunkId);

  // 1. Exact DID match wins over ANY catch-all, ordered by trunk-specificity then priority
  const exactMatches = matchingTrunk
    .filter((r) => r.didPattern !== "ANY" && r.didPattern === did)
    .sort((a, b) => {
      const aSpec = a.trunkId === trunkId && trunkId !== null ? 0 : 1;
      const bSpec = b.trunkId === trunkId && trunkId !== null ? 0 : 1;
      return aSpec - bSpec || a.priority - b.priority;
    });
  if (exactMatches.length > 0) {
    return exactMatches[0];
  }

  // 2. Fallback ANY catch-all route
  const catchAll = matchingTrunk
    .filter((r) => r.didPattern === "ANY")
    .sort((a, b) => a.priority - b.priority);
  return catchAll[0] ?? null;
}
