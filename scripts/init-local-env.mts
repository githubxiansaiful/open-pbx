import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const EXAMPLE_PATH = path.join(ROOT, ".env.example");
const ENV_PATH = path.join(ROOT, ".env");

function randomHex(bytes: number): string {
  return crypto.randomBytes(bytes).toString("hex");
}

function randomPassword(length = 24): string {
  // Alphanumeric only so it is safe in PostgreSQL URLs, ODBC DSNs, and Asterisk .conf files
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = crypto.randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

function randomPin(digits = 4): string {
  const max = 10 ** digits;
  const min = 10 ** (digits - 1);
  return String(crypto.randomInt(min, max));
}

if (fs.existsSync(ENV_PATH)) {
  console.log("[init-local-env] .env already exists; leaving untouched.");
  process.exit(0);
}

if (!fs.existsSync(EXAMPLE_PATH)) {
  console.error("[init-local-env] ERROR: .env.example not found.");
  process.exit(1);
}

const appDbPassword = randomPassword(24);
const cdrDbPassword = randomPassword(24);

const replacements: Record<string, string> = {
  "replace-with-64-char-hex-secret": randomHex(32),
  "replace-with-64-char-hex-encryption-key": randomHex(32),
  "replace-with-strong-db-admin-password": randomPassword(24),
  "replace-with-app-db-password": appDbPassword,
  "replace-with-cdr-db-password": cdrDbPassword,
  "replace-with-64-char-hex-service-token": randomHex(32),
  "replace-with-strong-ami-monitor-secret": randomPassword(24),
  "replace-with-strong-ami-provision-secret": randomPassword(24),
  "replace-with-strong-ari-secret": randomPassword(24),
  "replace-with-unique-sip-secret-101": randomPassword(20),
  "replace-with-unique-sip-secret-102": randomPassword(20),
  "replace-with-4-to-6-digit-pin-101": randomPin(4),
  "replace-with-4-to-6-digit-pin-102": randomPin(4),
  "replace-before-running-bootstrap-seed": randomPassword(20),
};

let content = fs.readFileSync(EXAMPLE_PATH, "utf8");
for (const [placeholder, generated] of Object.entries(replacements)) {
  content = content.replaceAll(placeholder, generated);
}

fs.writeFileSync(ENV_PATH, content, { encoding: "utf8", mode: 0o600 });
console.log("[init-local-env] Created local .env with unique cryptographic secrets (gitignored).");
