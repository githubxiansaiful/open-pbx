import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { encryptSecret, generateSipSecret } from "../lib/crypto.ts";

function loadEnv() {
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx === -1) continue;
    const k = trimmed.slice(0, idx).trim();
    const v = trimmed.slice(idx + 1).trim();
    if (!(k in process.env)) process.env[k] = v;
  }
}

loadEnv();

const prisma = new PrismaClient();

async function main() {
  const company = await prisma.company.findFirst({ orderBy: { createdAt: "asc" } });
  if (!company) {
    throw new Error("No company found. Run `npm run seed:admin` first.");
  }

  const instanceId = (process.env.PBX_INSTANCE_ID ?? "gta-pbx-lab").trim();
  const seeds = [
    {
      number: "101",
      displayName: "Lab User 101",
      secret: process.env.EXT_101_SECRET ?? "",
      vmPin: process.env.EXT_101_VM_PIN ?? "",
    },
    {
      number: "102",
      displayName: "Lab User 102",
      secret: process.env.EXT_102_SECRET ?? "",
      vmPin: process.env.EXT_102_VM_PIN ?? "",
    },
  ];

  for (const item of seeds) {
    if (!item.secret || item.secret.startsWith("replace-")) {
      throw new Error(`Missing generated SIP secret for lab extension ${item.number} in .env`);
    }

    const existing = await prisma.extension.findUnique({
      where: { companyId_number: { companyId: company.id, number: item.number } },
    });

    if (existing) {
      if (!existing.webrtcSecretEncrypted) {
        await prisma.extension.update({
          where: { id: existing.id },
          data: {
            webrtcSecretEncrypted: encryptSecret(generateSipSecret(20)),
            webrtcSecretVersion: 1,
          },
        });
        console.log(
          `[seed:extensions] Backfilled distinct encrypted WebRTC credential for extension ${item.number}.`,
        );
      } else {
        console.log(`[seed:extensions] Extension ${item.number} already exists; skipping.`);
      }
      continue;
    }

    await prisma.extension.create({
      data: {
        companyId: company.id,
        instanceId,
        number: item.number,
        displayName: item.displayName,
        callerIdName: item.displayName,
        callerIdNumber: item.number,
        sipUsername: item.number,
        sipSecretEncrypted: encryptSecret(item.secret),
        webrtcSecretEncrypted: encryptSecret(generateSipSecret(20)),
        webrtcSecretVersion: 1,
        voicemailEnabled: true,
        voicemailPinEncrypted: item.vmPin ? encryptSecret(item.vmPin) : null,
        outboundPermission: "INTERNAL_ONLY",
        maxContacts: 2,
        enabled: true,
      },
    });
    console.log(`[seed:extensions] Seeded lab extension ${item.number} with encrypted credentials.`);
  }
}

main()
  .catch((err) => {
    console.error("[seed:extensions] Failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
