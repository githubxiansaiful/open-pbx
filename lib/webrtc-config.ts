export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface SoftphoneSessionPayload {
  extensionNumber: string;
  displayName: string;
  sipUsername: string;
  sipSecret: string;
  sipDomain: string;
  wsServerUrl: string;
  wssServerUrl: string;
  preferredTransportUrl: string;
  iceServers: IceServerConfig[];
  browserLimitations: string[];
}

export const BROWSER_SOFTPHONE_LIMITATIONS: string[] = [
  "Incoming calls require this browser tab to remain open and active. Closed tabs or OS-suspended mobile browsers cannot receive SIP calls.",
  "Web browsers do not provide native VoIP push wake-up (CallKit/ConnectionService). Use a dedicated SIP desk phone or mobile SIP client for always-on ringing.",
  "Microphone access requires a secure context (HTTPS in staging/production, or localhost/127.0.0.1 in local development).",
  "Emergency calling (911/988) is not supported by the browser softphone lab.",
];

export function buildIceServersFromEnv(env: Record<string, string | undefined>): IceServerConfig[] {
  const servers: IceServerConfig[] = [];
  const rawStun = (env.WEBRTC_STUN_URLS ?? "").trim();
  if (rawStun) {
    const urls = rawStun
      .split(",")
      .map((u) => u.trim())
      .filter((u) => /^stuns?:/.test(u));
    if (urls.length > 0) {
      servers.push({ urls });
    }
  }

  const turnUrl = (env.WEBRTC_TURN_URL ?? "").trim();
  if (turnUrl && /^turns?:/.test(turnUrl)) {
    servers.push({
      urls: turnUrl,
      ...(env.WEBRTC_TURN_USERNAME ? { username: env.WEBRTC_TURN_USERNAME.trim() } : {}),
      ...(env.WEBRTC_TURN_CREDENTIAL ? { credential: env.WEBRTC_TURN_CREDENTIAL.trim() } : {}),
    });
  }

  return servers;
}

export function resolveSoftphoneWebSocketUrls(
  env: Record<string, string | undefined>,
  isHttpsPage: boolean,
): { wsServerUrl: string; wssServerUrl: string; preferredTransportUrl: string } {
  const wsServerUrl = (env.WEBRTC_WS_URL ?? "ws://127.0.0.1:8088/ws").trim();
  const wssServerUrl = (env.WEBRTC_WSS_URL ?? "wss://127.0.0.1:8089/ws").trim();
  return {
    wsServerUrl,
    wssServerUrl,
    preferredTransportUrl: isHttpsPage ? wssServerUrl : wsServerUrl,
  };
}
