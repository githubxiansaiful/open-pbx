import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth";
import { LoginForm } from "@/components/auth/login-form";

export const metadata: Metadata = {
  title: "Sign in",
};

async function LoginGate() {
  const session = await getCurrentSession();
  if (session) {
    redirect("/");
  }
  return <LoginForm />;
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-canvas text-xs text-ink-muted">
          Loading authentication…
        </div>
      }
    >
      <LoginGate />
    </Suspense>
  );
}
