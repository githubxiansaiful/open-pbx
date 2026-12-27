import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// =============================================================================
// GTA PBX — Mandatory 9-Viewport Light & Dark Responsive UI Verification
// Uses local headless Chrome via native WebSocket CDP (zero extra deps).
// Verifies: 320, 375, 390, 768, 1024, 1280, 1440, 1920, 2560 px widths
// across Light and Dark modes, checking zero horizontal overflow & zero errors.
// =============================================================================

const VIEWPORTS = [
  { width: 320, height: 640 },
  { width: 375, height: 812 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 2560, height: 1440 },
] as const;

const PROTECTED_ROUTES = [
  "/",
  "/softphone",
  "/calls/live",
  "/calls",
  "/extensions",
  "/trunks",
  "/routes/inbound",
  "/routes/outbound",
  "/ivrs",
  "/ring-groups",
  "/queues",
  "/schedules",
  "/audio",
  "/voicemail",
  "/recordings",
  "/reports",
  "/health",
  "/settings",
  "/users",
  "/audit",
  "/operations",
] as const;
const THEMES = ["light", "dark"] as const;
const BASE_URL = process.env.TEST_BASE_URL ?? "http://127.0.0.1:3000";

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

function findBrowser(): string {
  const candidates = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error("Neither Chrome nor Edge found for viewport verification.");
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class CdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  consoleErrors: string[] = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data)) as {
        id?: number;
        result?: unknown;
        error?: { message?: string };
        method?: string;
        params?: Record<string, unknown>;
      };
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) {
          entry.reject(new Error(msg.error.message ?? "CDP error"));
        } else {
          entry.resolve(msg.result);
        }
      } else if (msg.method === "Runtime.exceptionThrown") {
        this.consoleErrors.push(JSON.stringify(msg.params));
      }
    });
  }

  static async connect(wsUrl: string): Promise<CdpClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error("WebSocket CDP connect failed")), { once: true });
    });
    return new CdpClient(ws);
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T>(expression: string): Promise<T> {
    const res = (await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })) as { result?: { value?: T }; exceptionDetails?: { text?: string } };
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${res.exceptionDetails.text ?? "unknown"}`);
    }
    return res.result?.value as T;
  }

  close() {
    this.ws.close();
  }
}

async function getAdminCookie(): Promise<string> {
  const email = process.env.BOOTSTRAP_ADMIN_EMAIL ?? "";
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD ?? "";
  const res = await fetch(`${BASE_URL}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE_URL },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200, "Admin login failed for viewport audit");
  const setCookie = res.headers.get("set-cookie") ?? "";
  const match = setCookie.match(/gta_pbx_session=([^;]+)/);
  assert.ok(match, "Missing session cookie");
  return match[1];
}

async function main() {
  const browserPath = findBrowser();
  const port = 9229;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gta-pbx-cdp-"));
  const proc = spawn(
    browserPath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );

  let cdp: CdpClient | null = null;
  const cookieToken = await getAdminCookie();

  try {
    let wsUrl = "";
    for (let i = 0; i < 30; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`);
        const pages = (await res.json()) as Array<{ type: string; webSocketDebuggerUrl?: string }>;
        const target = pages.find((p) => p.type === "page" && p.webSocketDebuggerUrl);
        if (target?.webSocketDebuggerUrl) {
          wsUrl = target.webSocketDebuggerUrl;
          break;
        }
      } catch {
        // wait
      }
      await sleep(250);
    }
    assert.ok(wsUrl, "Failed to obtain Chrome CDP websocket URL");

    cdp = await CdpClient.connect(wsUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Network.enable");

    const verifyPageAtViewports = async (route: string) => {
      await cdp!.send("Page.navigate", { url: `${BASE_URL}${route}` });
      await sleep(700);

      for (const theme of THEMES) {
        await cdp!.evaluate(`(() => {
          localStorage.setItem('gta-pbx-theme', '${theme}');
          document.documentElement.classList.toggle('dark', ${theme === "dark"});
          return document.documentElement.classList.contains('dark');
        })()`);

        for (const vp of VIEWPORTS) {
          await cdp!.send("Emulation.setDeviceMetricsOverride", {
            width: vp.width,
            height: vp.height,
            deviceScaleFactor: 1,
            mobile: vp.width < 768,
          });
          await sleep(60);

          const metrics = await cdp!.evaluate<{
            scrollWidth: number;
            innerWidth: number;
            bodyTextLen: number;
            hasDark: boolean;
            pathname: string;
          }>(`(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            bodyTextLen: (document.body.innerText || '').trim().length,
            hasDark: document.documentElement.classList.contains('dark'),
            pathname: window.location.pathname
          }))()`);

          assert.equal(metrics.pathname, route, `Unexpected redirect from ${route} -> ${metrics.pathname}`);
          assert.equal(metrics.hasDark, theme === "dark", `Theme mismatch on ${route}`);
          assert.ok(metrics.bodyTextLen > 40, `Empty page body on ${route} @ ${vp.width}px`);
          assert.ok(
            metrics.scrollWidth <= metrics.innerWidth + 1,
            `Horizontal overflow on ${route} [${theme}] @ ${vp.width}px: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`,
          );
        }
      }
      console.log(`[PASS] ${route} verified across all 9 viewports (320px–2560px) in light & dark themes`);
    };

    // 1. Verify /login unauthenticated
    await verifyPageAtViewports("/login");

    // 2. Set authenticated HttpOnly session cookie and verify all protected routes
    await cdp.send("Network.setCookie", {
      name: "gta_pbx_session",
      value: cookieToken,
      url: BASE_URL,
      httpOnly: true,
      sameSite: "Lax",
    });

    for (const route of PROTECTED_ROUTES) {
      await verifyPageAtViewports(route);
    }

    assert.equal(
      cdp.consoleErrors.length,
      0,
      `Uncaught runtime JS errors during viewport audit: ${cdp.consoleErrors.join(" | ")}`,
    );
    console.log(
      `=== ALL ${VIEWPORTS.length} VIEWPORTS × ${THEMES.length} THEMES × ${PROTECTED_ROUTES.length + 1} ROUTES PASSED WITH ZERO OVERFLOW & ZERO JS ERRORS ===`,
    );
  } finally {
    cdp?.close();
    proc.kill();
    await fetch(`${BASE_URL}/api/v1/auth/logout`, {
      method: "POST",
      headers: { Origin: BASE_URL, Cookie: `gta_pbx_session=${cookieToken}` },
    }).catch(() => {});
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup lock on Windows
    }
  }
}

main().catch((err) => {
  console.error("[FAIL]", err);
  process.exit(1);
});
