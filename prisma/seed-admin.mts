import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { hashPassword } from "../lib/password.ts";

function loadEnvIfMissing() {
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnvIfMissing();

const email = (process.env.BOOTSTRAP_ADMIN_EMAIL ?? "").trim().toLowerCase();
const password = process.env.BOOTSTRAP_ADMIN_PASSWORD ?? "";
const timezone = (process.env.PBX_TIMEZONE ?? "America/Toronto").trim();
const companyName = (process.env.BOOTSTRAP_COMPANY_NAME ?? "GTA PBX Lab").trim();
const companySlug = (process.env.BOOTSTRAP_COMPANY_SLUG ?? "gta-pbx-lab").trim();

if (!email || !email.includes("@")) {
  console.error("[seed:admin] ERROR: BOOTSTRAP_ADMIN_EMAIL must be set in .env or environment.");
  process.exit(1);
}

if (password.length < 12 || password.startsWith("replace-")) {
  console.error("[seed:admin] ERROR: BOOTSTRAP_ADMIN_PASSWORD must be at least 12 characters and not a placeholder.");
  process.exit(1);
}

const prisma = new PrismaClient();

async function main() {
  const company = await prisma.company.upsert({
    where: { slug: companySlug },
    update: {},
    create: {
      slug: companySlug,
      name: companyName,
      timezone,
      recordingEnabled: false,
      recordingConsentRequired: true,
      retentionDays: 90,
      sessionTtlHours: 12,
    },
  });

  const existingUser = await prisma.user.findUnique({ where: { email } });

  let userId: string;
  let created = false;
  if (existingUser) {
    userId = existingUser.id;
  } else {
    const passwordHash = await hashPassword(password);
    const createdUser = await prisma.user.create({
      data: {
        email,
        displayName: "System Administrator",
        passwordHash,
        isActive: true,
      },
    });
    userId = createdUser.id;
    created = true;
  }

  await prisma.membership.upsert({
    where: {
      userId_companyId: {
        userId,
        companyId: company.id,
      },
    },
    update: { role: "ADMIN" },
    create: {
      userId,
      companyId: company.id,
      role: "ADMIN",
    },
  });

  await prisma.auditLog.create({
    data: {
      companyId: company.id,
      actorUserId: userId,
      actorEmail: email,
      action: "bootstrap.admin.seed",
      targetType: "User",
      targetId: userId,
      result: "SUCCESS",
      correlationId: crypto.randomUUID(),
      metadata: { created, companySlug: company.slug, timezone: company.timezone },
    },
  });

  console.log(
    `[seed:admin] ${created ? "Created" : "Verified existing"} ADMIN user (${email}) in company '${company.name}' (${company.timezone}).`,
  );
}

main()
  .catch((err) => {
    console.error("[seed:admin] Failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
