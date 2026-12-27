"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Lock, Moon, ShieldCheck, Sun } from "lucide-react";
import { Button, Input, Label } from "@/components/ui/primitives";
import { useTheme } from "@/components/theme-provider";

export function LoginForm() {
  const router = useRouter();
  const { resolvedTheme, toggleTheme } = useTheme();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!email.trim() || !password) {
      setError("Enter both your email address and password.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });

      const payload = (await res.json()) as {
        ok?: boolean;
        error?: { message?: string };
      };

      if (!res.ok || !payload.ok) {
        setError(payload.error?.message ?? "Sign in failed. Please check your credentials.");
        return;
      }

      router.push("/");
      router.refresh();
    } catch {
      setError("Unable to reach the GTA PBX server. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col justify-between bg-canvas px-4 py-6 text-ink">
      <div className="mx-auto flex w-full max-w-5xl items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-md bg-ink text-canvas">
            <ShieldCheck className="h-4 w-4" />
          </div>
          <div>
            <span className="text-sm font-semibold tracking-tight text-ink">GTA PBX</span>
            <span className="ml-2 rounded border border-border bg-subtle px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
              Enterprise Console
            </span>
          </div>
        </div>
        <Button
          variant="outline"
          size="icon"
          onClick={toggleTheme}
          aria-label={`Switch to ${resolvedTheme === "dark" ? "light" : "dark"} theme`}
        >
          {resolvedTheme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </Button>
      </div>

      <main className="mx-auto my-8 w-full max-w-sm">
        <div className="rounded-lg border border-border bg-card p-6 sm:p-7">
          <div className="mb-6">
            <h1 className="text-lg font-semibold tracking-tight text-ink">
              Sign in to GTA PBX
            </h1>
            <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
              Enter your operator credentials to access the telephony management console.
            </p>
          </div>

          {error ? (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2.5 rounded-md border border-red-500/25 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-400"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          ) : null}

          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <div className="space-y-1.5">
              <Label htmlFor="login-email">Email address</Label>
              <Input
                id="login-email"
                name="email"
                type="email"
                autoComplete="email"
                autoFocus
                required
                placeholder="operator@company.local"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={submitting}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="login-password">Password</Label>
              <Input
                id="login-password"
                name="password"
                type="password"
                autoComplete="current-password"
                required
                placeholder="Enter your password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={submitting}
              />
            </div>

            <Button
              type="submit"
              variant="primary"
              size="lg"
              className="w-full"
              disabled={submitting}
            >
              <Lock className="h-3.5 w-3.5" />
              {submitting ? "Signing in…" : "Sign in"}
            </Button>
          </form>

          <div className="mt-5 border-t border-border pt-4 text-[11px] leading-relaxed text-ink-muted">
            Sessions are server-validated and expire automatically. All sign-in attempts are
            recorded in the audit log.
          </div>
        </div>
      </main>

      <footer className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
        <span>GTA PBX · Powered by Asterisk 22 LTS</span>
        <span>Local lab · No emergency calling support</span>
      </footer>
    </div>
  );
}
