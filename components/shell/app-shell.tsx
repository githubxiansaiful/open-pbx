"use client";

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Activity,
  BarChart3,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Clock,
  Disc,
  FileAudio,
  FileSearch,
  GitBranch,
  GitFork,
  Headphones,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Network,
  Phone,
  PhoneCall,
  Radio,
  Route,
  Settings,
  ShieldCheck,
  Sun,
  Users,
  UsersRound,
  Voicemail,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useTheme } from "@/components/theme-provider";
import { Badge, Button, type StatusTone } from "@/components/ui/primitives";
import { hasPermission, type Permission, type RoleName } from "@/lib/rbac";

export interface ShellUserInfo {
  id: string;
  email: string;
  displayName: string;
  role: RoleName;
  extensionNumber: string | null;
  companyName: string;
  timezone: string;
}

interface NavItem {
  label: string;
  href: string;
  icon: typeof LayoutDashboard;
  permission?: Permission;
}

interface UpcomingNavItem {
  label: string;
  phase: string;
  icon: typeof Phone;
}

const MONITOR_NAV: NavItem[] = [
  { label: "Overview", href: "/", icon: LayoutDashboard },
  { label: "Softphone", href: "/softphone", icon: Phone, permission: "softphone:use" },
  { label: "Live Calls", href: "/calls/live", icon: Radio },
  { label: "Call History", href: "/calls", icon: PhoneCall },
  { label: "Extensions", href: "/extensions", icon: Phone, permission: "pbx:read" },
  { label: "SIP Trunks", href: "/trunks", icon: Network, permission: "pbx:read" },
  { label: "Inbound Routes", href: "/routes/inbound", icon: GitBranch, permission: "pbx:read" },
  { label: "Outbound Routes", href: "/routes/outbound", icon: Route, permission: "pbx:read" },
  { label: "System Health", href: "/health", icon: Activity, permission: "health:read:basic" },
];

const CALL_FLOW_NAV: NavItem[] = [
  { label: "IVR Builder", href: "/ivrs", icon: GitFork, permission: "pbx:read" },
  { label: "Ring Groups", href: "/ring-groups", icon: UsersRound, permission: "pbx:read" },
  { label: "Call Queues", href: "/queues", icon: Headphones, permission: "pbx:read" },
  { label: "Schedules", href: "/schedules", icon: CalendarClock, permission: "pbx:read" },
  { label: "Audio Prompts", href: "/audio", icon: FileAudio, permission: "pbx:read" },
];

const MEDIA_REPORTS_NAV: NavItem[] = [
  { label: "Voicemail", href: "/voicemail", icon: Voicemail, permission: "voicemail:read:own" },
  { label: "Recordings", href: "/recordings", icon: Disc, permission: "recordings:read:own" },
  { label: "Call Reports", href: "/reports", icon: BarChart3, permission: "reports:read" },
];

const ADMIN_NAV: NavItem[] = [
  { label: "Users & Roles", href: "/users", icon: Users, permission: "users:read" },
  { label: "Audit Log", href: "/audit", icon: FileSearch, permission: "audit:read" },
  { label: "Operations", href: "/operations", icon: ShieldCheck, permission: "ops:read" },
  { label: "Settings", href: "/settings", icon: Settings, permission: "settings:read" },
];

const UPCOMING_TELEPHONY_NAV: UpcomingNavItem[] = [];

const ROUTE_TITLES: Record<string, string> = {
  "/": "Overview",
  "/softphone": "Browser Softphone",
  "/calls/live": "Live Calls",
  "/calls": "Call History",
  "/extensions": "Extensions",
  "/trunks": "SIP Trunks",
  "/routes/inbound": "Inbound Routes",
  "/routes/outbound": "Outbound Routes",
  "/ivrs": "IVR Flow Builder",
  "/ring-groups": "Ring Groups",
  "/queues": "Call Queues",
  "/schedules": "Schedules & Holidays",
  "/audio": "Audio Prompts",
  "/voicemail": "Voicemail Inbox",
  "/recordings": "Call Recordings",
  "/reports": "Call Reports",
  "/health": "System Health",
  "/users": "Users & Roles",
  "/audit": "Audit Log",
  "/operations": "Operations & Hardening",
  "/settings": "Settings",
};

const SIDEBAR_KEY = "gta-pbx-sidebar-collapsed";
const sidebarListeners = new Set<() => void>();

function subscribeSidebar(cb: () => void) {
  sidebarListeners.add(cb);
  return () => {
    sidebarListeners.delete(cb);
  };
}

function getSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_KEY) === "true";
  } catch {
    return false;
  }
}

export function AppShell({
  user,
  healthStatus,
  children,
}: {
  user: ShellUserInfo;
  healthStatus: "healthy" | "degraded" | "offline";
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { resolvedTheme, toggleTheme } = useTheme();
  const collapsed = useSyncExternalStore(subscribeSidebar, getSidebarCollapsed, () => false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobileOpen]);

  const toggleCollapsed = () => {
    const next = !collapsed;
    try {
      window.localStorage.setItem(SIDEBAR_KEY, String(next));
    } catch {
      // ignore
    }
    for (const cb of sidebarListeners) cb();
  };

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await fetch("/api/v1/auth/logout", { method: "POST" });
      router.push("/login");
      router.refresh();
    } finally {
      setSigningOut(false);
    }
  };

  const pageTitle = ROUTE_TITLES[pathname] ?? "Workspace";
  const healthTone: StatusTone =
    healthStatus === "healthy" ? "ok" : healthStatus === "degraded" ? "warn" : "err";
  const healthLabel =
    healthStatus === "healthy"
      ? "Engine Online"
      : healthStatus === "degraded"
        ? "Degraded"
        : "Offline";

  const visibleMonitorNav = MONITOR_NAV.filter(
    (item) => !item.permission || hasPermission(user.role, item.permission),
  );
  const visibleCallFlowNav = CALL_FLOW_NAV.filter(
    (item) => !item.permission || hasPermission(user.role, item.permission),
  );
  const visibleMediaNav = MEDIA_REPORTS_NAV.filter((item) => {
    if (item.href === "/voicemail") {
      return hasPermission(user.role, "voicemail:read:all") || hasPermission(user.role, "voicemail:read:own");
    }
    if (item.href === "/recordings") {
      return hasPermission(user.role, "recordings:read:all") || hasPermission(user.role, "recordings:read:own");
    }
    return !item.permission || hasPermission(user.role, item.permission);
  });
  const visibleAdminNav = ADMIN_NAV.filter(
    (item) => !item.permission || hasPermission(user.role, item.permission),
  );

  const renderSidebarContent = (isCompact: boolean) => (
    <div className="flex h-full flex-col">
      {/* Brand Header */}
      <div className="flex h-14 items-center justify-between border-b border-border px-3.5">
        <Link
          href="/"
          className="flex min-w-0 items-center gap-2.5 rounded-md py-1 focus-visible:outline-2"
        >
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-ink text-canvas">
            <ShieldCheck className="h-4 w-4" />
          </div>
          {!isCompact ? (
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold tracking-tight text-ink">
                GTA PBX
              </div>
              <div className="truncate text-[11px] text-ink-muted">
                {user.companyName}
              </div>
            </div>
          ) : null}
        </Link>
        <button
          type="button"
          onClick={toggleCollapsed}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          className="hidden h-7 w-7 items-center justify-center rounded-md text-ink-muted hover:bg-hover hover:text-ink lg:inline-flex"
        >
          {collapsed ? (
            <ChevronRight className="h-4 w-4" />
          ) : (
            <ChevronLeft className="h-4 w-4" />
          )}
        </button>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          aria-label="Close navigation menu"
          className="inline-flex h-9 w-9 items-center justify-center rounded-md text-ink-muted hover:bg-hover hover:text-ink lg:hidden"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Navigation Groups */}
      <nav aria-label="Main navigation" className="flex-1 space-y-5 overflow-y-auto px-2.5 py-4">
        <div>
          {!isCompact ? (
            <p className="mb-1.5 px-2.5 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
              Monitor
            </p>
          ) : null}
          <ul className="space-y-0.5">
            {visibleMonitorNav.map((item) => {
              const active = pathname === item.href;
              const Icon = item.icon;
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={() => setMobileOpen(false)}
                    title={isCompact ? item.label : undefined}
                    className={cn(
                      "flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors",
                      active
                        ? "bg-subtle font-medium text-ink"
                        : "text-ink-secondary hover:bg-hover hover:text-ink",
                      isCompact && "justify-center px-0",
                    )}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    {!isCompact ? <span className="truncate">{item.label}</span> : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>

        {visibleCallFlowNav.length > 0 ? (
          <div>
            {!isCompact ? (
              <p className="mb-1.5 px-2.5 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                Call Flows
              </p>
            ) : null}
            <ul className="space-y-0.5">
              {visibleCallFlowNav.map((item) => {
                const active = pathname === item.href;
                const Icon = item.icon;
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      onClick={() => setMobileOpen(false)}
                      title={isCompact ? item.label : undefined}
                      className={cn(
                        "flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors",
                        active
                          ? "bg-subtle font-medium text-ink"
                          : "text-ink-secondary hover:bg-hover hover:text-ink",
                        isCompact && "justify-center px-0",
                      )}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      {!isCompact ? <span className="truncate">{item.label}</span> : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        {visibleMediaNav.length > 0 ? (
          <div>
            {!isCompact ? (
              <p className="mb-1.5 px-2.5 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                Media & Reports
              </p>
            ) : null}
            <ul className="space-y-0.5">
              {visibleMediaNav.map((item) => {
                const active = pathname === item.href;
                const Icon = item.icon;
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      onClick={() => setMobileOpen(false)}
                      title={isCompact ? item.label : undefined}
                      className={cn(
                        "flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors",
                        active
                          ? "bg-subtle font-medium text-ink"
                          : "text-ink-secondary hover:bg-hover hover:text-ink",
                        isCompact && "justify-center px-0",
                      )}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      {!isCompact ? <span className="truncate">{item.label}</span> : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        {visibleAdminNav.length > 0 ? (
          <div>
            {!isCompact ? (
              <p className="mb-1.5 px-2.5 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                Administration
              </p>
            ) : null}
            <ul className="space-y-0.5">
              {visibleAdminNav.map((item) => {
                const active = pathname === item.href;
                const Icon = item.icon;
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      title={isCompact ? item.label : undefined}
                      className={cn(
                        "flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors",
                        active
                          ? "bg-subtle font-medium text-ink"
                          : "text-ink-secondary hover:bg-hover hover:text-ink",
                        isCompact && "justify-center px-0",
                      )}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      {!isCompact ? <span className="truncate">{item.label}</span> : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        {UPCOMING_TELEPHONY_NAV.length > 0 ? (
          <div>
            {!isCompact ? (
              <p className="mb-1.5 px-2.5 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                Telephony (Planned)
              </p>
            ) : null}
            <ul className="space-y-0.5">
              {UPCOMING_TELEPHONY_NAV.map((item) => {
                const Icon = item.icon;
                return (
                  <li key={item.label}>
                    <div
                      aria-disabled="true"
                      title={`${item.label} — scheduled in ${item.phase}`}
                      className={cn(
                        "flex h-8 cursor-default items-center justify-between gap-2 rounded-md px-2.5 text-xs text-ink-muted/75",
                        isCompact && "justify-center px-0",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <Icon className="h-3.5 w-3.5 shrink-0" />
                        {!isCompact ? <span className="truncate">{item.label}</span> : null}
                      </span>
                      {!isCompact ? (
                        <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                          {item.phase}
                        </span>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
      </nav>

      {/* Account Footer */}
      <div className="border-t border-border p-2.5">
        <div
          className={cn(
            "flex items-center gap-2.5 rounded-md px-2 py-1.5",
            isCompact && "justify-center px-0",
          )}
        >
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border bg-subtle text-xs font-semibold text-ink">
            {user.displayName.slice(0, 2).toUpperCase()}
          </div>
          {!isCompact ? (
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-medium text-ink">{user.displayName}</p>
              <p className="truncate text-[11px] text-ink-muted">{user.role}</p>
            </div>
          ) : null}
        </div>
        <Button
          variant="ghost"
          size={isCompact ? "icon" : "sm"}
          onClick={handleSignOut}
          disabled={signingOut}
          title="Sign out"
          className={cn("mt-1.5 w-full justify-start text-ink-secondary", isCompact && "justify-center")}
        >
          <LogOut className="h-4 w-4 shrink-0" />
          {!isCompact ? <span>{signingOut ? "Signing out…" : "Sign out"}</span> : null}
        </Button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen w-full overflow-x-clip bg-canvas text-ink">
      {/* Desktop Fixed Collapsible Sidebar */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-40 hidden h-dvh border-r border-border bg-card transition-[width] duration-150 lg:block",
          collapsed ? "w-[68px]" : "w-[248px]",
        )}
      >
        {renderSidebarContent(collapsed)}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen ? (
        <div
          className="fixed inset-0 z-50 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation drawer"
        >
          <div
            className="fixed inset-0 bg-black/45"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 h-full w-72 max-w-[85vw] border-r border-border bg-card shadow-xl">
            {renderSidebarContent(false)}
          </aside>
        </div>
      ) : null}

      {/* Main Content Area */}
      <div
        className={cn(
          "flex min-w-0 flex-1 flex-col transition-[padding-left] duration-150",
          collapsed ? "lg:pl-[68px]" : "lg:pl-[248px]",
        )}
      >
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-2 border-b border-border bg-card/95 px-3 backdrop-blur-xs sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-ink-secondary hover:bg-hover hover:text-ink lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-sm">
              <span className="hidden text-ink-muted sm:inline">GTA PBX</span>
              <span className="hidden text-ink-muted sm:inline">/</span>
              <span className="truncate font-medium text-ink">{pageTitle}</span>
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <span
              title={`Business timezone: ${user.timezone}`}
              className="hidden items-center gap-1.5 rounded-md border border-border bg-subtle px-2 py-1 text-xs text-ink-secondary md:inline-flex"
            >
              <Clock className="h-3.5 w-3.5 text-ink-muted" />
              <span className="font-mono text-[11px]">{user.timezone}</span>
            </span>

            <Link href="/health" className="inline-flex items-center">
              <Badge tone={healthTone} dot>
                <span className="hidden sm:inline">{healthLabel}</span>
                <span className="sm:hidden">
                  {healthStatus === "healthy" ? "OK" : healthStatus === "degraded" ? "Warn" : "Down"}
                </span>
              </Badge>
            </Link>

            <Button
              variant="outline"
              size="icon"
              onClick={toggleTheme}
              aria-label={`Switch to ${resolvedTheme === "dark" ? "light" : "dark"} theme`}
              className="h-9 w-9"
            >
              {resolvedTheme === "dark" ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </Button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1440px] flex-1 px-3 py-5 sm:px-6 sm:py-6">
          {children}
        </main>
      </div>
    </div>
  );
}
