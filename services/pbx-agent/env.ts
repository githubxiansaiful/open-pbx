import fs from "node:fs";
import path from "node:path";

export interface PbxAgentConfig {
  instanceId: string;
  host: string;
  port: number;
  token: string;
  amiHost: string;
  amiPort: number;
  amiUsername: string;
  amiSecret: string;
  amiProvisionUsername: string;
  amiProvisionSecret: string;
  asteriskExternalIp: string;
  generatedConfigDir: string;
  reconcileIntervalMs: number;
}

export function loadAgentEnv(): PbxAgentConfig {
  const envPath = path.join(process.cwd(), ".env");
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const idx = trimmed.indexOf("=");
      if (idx === -1) continue;
      const key = trimmed.slice(0, idx).trim();
      const val = trimmed.slice(idx + 1).trim();
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
  }

  const required = [
    "DATABASE_URL",
    "PBX_AGENT_TOKEN",
    "ENCRYPTION_KEY",
    "AMI_USERNAME",
    "AMI_SECRET",
    "AMI_PROVISION_USERNAME",
    "AMI_PROVISION_SECRET",
  ] as const;
  for (const key of required) {
    if (!process.env[key] || process.env[key]!.startsWith("replace-")) {
      throw new Error(`Required environment variable ${key} is missing or still a placeholder.`);
    }
  }

  return {
    instanceId: (process.env.PBX_INSTANCE_ID ?? "gta-pbx-lab").trim(),
    host: (process.env.PBX_AGENT_HOST ?? "127.0.0.1").trim(),
    port: Number(process.env.PBX_AGENT_PORT ?? "4000"),
    token: process.env.PBX_AGENT_TOKEN!.trim(),
    amiHost: (process.env.AMI_HOST ?? "127.0.0.1").trim(),
    amiPort: Number(process.env.AMI_PORT ?? "5038"),
    amiUsername: process.env.AMI_USERNAME!.trim(),
    amiSecret: process.env.AMI_SECRET!.trim(),
    amiProvisionUsername: process.env.AMI_PROVISION_USERNAME!.trim(),
    amiProvisionSecret: process.env.AMI_PROVISION_SECRET!.trim(),
    asteriskExternalIp: (process.env.ASTERISK_EXTERNAL_IP ?? "127.0.0.1").trim(),
    generatedConfigDir: path.resolve(
      process.cwd(),
      (process.env.ASTERISK_GENERATED_CONFIG_DIR ?? "./storage/asterisk-generated").trim(),
    ),
    reconcileIntervalMs: Number(process.env.PBX_RECONCILE_INTERVAL_MS ?? "3000"),
  };
}
