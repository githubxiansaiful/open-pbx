"use client";

import {
  useEffect,
  useId,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
} from "react";
import { AlertTriangle, HelpCircle, Lock, X } from "lucide-react";
import { cn } from "@/lib/utils";

// -----------------------------------------------------------------------------
// Button
// -----------------------------------------------------------------------------
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "outline" | "ghost" | "destructive";
  size?: "sm" | "md" | "lg" | "icon";
}

export function Button({
  variant = "primary",
  size = "md",
  className,
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        "inline-flex items-center justify-center gap-2 rounded-md font-medium transition-colors disabled:pointer-events-none disabled:opacity-50",
        variant === "primary" &&
          "bg-accent text-accent-ink hover:bg-accent-hover shadow-[0_1px_2px_rgba(0,0,0,0.06)]",
        variant === "secondary" &&
          "bg-subtle text-ink hover:bg-hover border border-border",
        variant === "outline" &&
          "border border-border bg-card text-ink hover:bg-hover",
        variant === "ghost" && "text-ink-secondary hover:bg-hover hover:text-ink",
        variant === "destructive" &&
          "bg-red-600 text-white hover:bg-red-700 dark:bg-red-600 dark:hover:bg-red-500",
        size === "sm" && "h-8 px-3 text-xs",
        size === "md" && "h-9 px-3.5 text-sm",
        size === "lg" && "h-10 px-4 text-sm",
        size === "icon" && "h-9 w-9 p-0",
        className,
      )}
      {...props}
    />
  );
}

// -----------------------------------------------------------------------------
// Form Inputs
// -----------------------------------------------------------------------------
export function Label({
  children,
  htmlFor,
  className,
  tooltip,
}: {
  children: ReactNode;
  htmlFor?: string;
  className?: string;
  tooltip?: string;
}) {
  return (
    <div className={cn("flex items-center gap-1.5", className)}>
      <label htmlFor={htmlFor} className="text-xs font-medium text-ink">
        {children}
      </label>
      {tooltip ? <InfoTooltip text={tooltip} /> : null}
    </div>
  );
}

export function Input({
  className,
  ...props
}: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        "flex h-9 w-full rounded-md border border-border bg-card px-3 py-1.5 text-sm text-ink placeholder:text-ink-muted transition-colors focus:border-accent disabled:cursor-not-allowed disabled:opacity-60",
        className,
      )}
      {...props}
    />
  );
}

export function Select({
  className,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        "flex h-9 w-full rounded-md border border-border bg-card px-3 py-1.5 text-sm text-ink transition-colors focus:border-accent disabled:cursor-not-allowed disabled:opacity-60",
        className,
      )}
      {...props}
    >
      {children}
    </select>
  );
}

export function Switch({
  checked,
  onCheckedChange,
  disabled,
  id,
  ariaLabel,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  ariaLabel: string;
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-transparent transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        checked ? "bg-accent" : "bg-border-strong",
      )}
    >
      <span
        className={cn(
          "pointer-events-none block h-4 w-4 rounded-full bg-white shadow-xs transition-transform",
          checked ? "translate-x-4" : "translate-x-0.5",
        )}
      />
    </button>
  );
}

// -----------------------------------------------------------------------------
// Tooltip (accessible hover + focus)
// -----------------------------------------------------------------------------
export function InfoTooltip({ text }: { text: string }) {
  const tipId = useId();
  return (
    <span className="group relative inline-flex items-center">
      <button
        type="button"
        aria-describedby={tipId}
        className="inline-flex h-4 w-4 items-center justify-center rounded-full text-ink-muted hover:text-ink"
        tabIndex={0}
      >
        <HelpCircle className="h-3.5 w-3.5" />
        <span className="sr-only">More information</span>
      </button>
      <span
        id={tipId}
        role="tooltip"
        className="pointer-events-none invisible absolute bottom-full left-1/2 z-40 mb-1.5 w-56 -translate-x-1/2 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs font-normal leading-relaxed text-ink shadow-md opacity-0 transition-opacity group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100"
      >
        {text}
      </span>
    </span>
  );
}

// -----------------------------------------------------------------------------
// Card & Stat Widget
// -----------------------------------------------------------------------------
export function Card({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        "rounded-lg border border-border bg-card",
        className,
      )}
    >
      {children}
    </section>
  );
}

export function CardHeader({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3.5 sm:px-5",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function CardTitle({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <h2 className={cn("text-sm font-semibold tracking-tight text-ink", className)}>
      {children}
    </h2>
  );
}

export function CardDescription({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <p className={cn("mt-0.5 text-xs text-ink-secondary", className)}>
      {children}
    </p>
  );
}

export function CardContent({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={cn("p-4 sm:p-5", className)}>{children}</div>;
}

export function StatCard({
  label,
  value,
  subtext,
  icon,
  badge,
}: {
  label: string;
  value: string | number;
  subtext?: string;
  icon?: ReactNode;
  badge?: ReactNode;
}) {
  return (
    <Card className="p-4">
      <div className="flex items-start justify-between gap-2">
        <span className="text-xs font-medium text-ink-secondary">{label}</span>
        {icon ? <span className="text-ink-muted">{icon}</span> : null}
      </div>
      <div className="mt-2 flex items-baseline justify-between gap-2">
        <span className="text-2xl font-semibold tracking-tight text-ink tabular-nums">
          {value}
        </span>
        {badge}
      </div>
      {subtext ? (
        <p className="mt-1.5 text-xs text-ink-muted">{subtext}</p>
      ) : null}
    </Card>
  );
}

// -----------------------------------------------------------------------------
// Badges & Status Indicators
// -----------------------------------------------------------------------------
export type StatusTone =
  | "neutral"
  | "ok"
  | "warn"
  | "err"
  | "accent"
  | "available"
  | "ringing"
  | "busy"
  | "offline"
  | "unregistered";

const TONE_CLASSES: Record<StatusTone, string> = {
  neutral: "border-border bg-subtle text-ink-secondary",
  ok: "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  available: "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  warn: "border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  ringing: "border-sky-500/25 bg-sky-500/10 text-sky-700 dark:text-sky-400",
  busy: "border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  err: "border-red-500/25 bg-red-500/10 text-red-700 dark:text-red-400",
  offline: "border-red-500/25 bg-red-500/10 text-red-700 dark:text-red-400",
  unregistered: "border-border bg-subtle text-ink-muted",
  accent: "border-accent/25 bg-accent-soft text-accent",
};

const DOT_CLASSES: Record<StatusTone, string> = {
  neutral: "bg-zinc-400",
  ok: "bg-emerald-500",
  available: "bg-emerald-500",
  warn: "bg-amber-500",
  ringing: "bg-sky-500",
  busy: "bg-amber-500",
  err: "bg-red-500",
  offline: "bg-red-500",
  unregistered: "bg-zinc-400",
  accent: "bg-accent",
};

export function Badge({
  children,
  tone = "neutral",
  dot = false,
  className,
}: {
  children: ReactNode;
  tone?: StatusTone;
  dot?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap",
        TONE_CLASSES[tone],
        className,
      )}
    >
      {dot ? (
        <span
          aria-hidden="true"
          className={cn("h-1.5 w-1.5 shrink-0 rounded-full", DOT_CLASSES[tone])}
        />
      ) : null}
      {children}
    </span>
  );
}

// -----------------------------------------------------------------------------
// Skeletons & States (Empty, Error, Permission Denied)
// -----------------------------------------------------------------------------
export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn("animate-pulse rounded-md bg-subtle", className)}
    />
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border bg-canvas/50 px-6 py-10 text-center">
      {icon ? (
        <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-card text-ink-muted">
          {icon}
        </div>
      ) : null}
      <h3 className="text-sm font-medium text-ink">{title}</h3>
      <p className="mt-1 max-w-md text-xs leading-relaxed text-ink-secondary">
        {description}
      </p>
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export function ErrorState({
  title = "Unable to load data",
  description,
  onRetry,
}: {
  title?: string;
  description: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-3 rounded-lg border border-red-500/25 bg-red-500/5 p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
        <div>
          <p className="text-sm font-medium text-ink">{title}</p>
          <p className="mt-0.5 text-xs text-ink-secondary">{description}</p>
        </div>
      </div>
      {onRetry ? (
        <Button variant="outline" size="sm" onClick={onRetry}>
          Retry
        </Button>
      ) : null}
    </div>
  );
}

export function PermissionDeniedState({
  role,
  requiredScope,
}: {
  role: string;
  requiredScope: string;
}) {
  return (
    <Card className="p-8 text-center">
      <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-subtle text-ink-muted">
        <Lock className="h-5 w-5" />
      </div>
      <h2 className="text-base font-semibold text-ink">Access Restricted</h2>
      <p className="mx-auto mt-1.5 max-w-md text-sm text-ink-secondary">
        Your current role (<span className="font-medium text-ink">{role}</span>) does not include{" "}
        <span className="font-mono text-xs text-ink">{requiredScope}</span> permissions. Contact a
        GTA PBX administrator if you require access.
      </p>
    </Card>
  );
}

// -----------------------------------------------------------------------------
// Responsive Table Wrapper
// -----------------------------------------------------------------------------
export function TableContainer({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "w-full overflow-x-auto rounded-lg border border-border bg-card",
        className,
      )}
    >
      {children}
    </div>
  );
}

// -----------------------------------------------------------------------------
// Modal & Confirmation Dialog
// -----------------------------------------------------------------------------
export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = "md",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: "md" | "lg";
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={cn(
          "w-full rounded-lg border border-border bg-card shadow-lg",
          size === "lg" ? "max-w-2xl" : "max-w-lg",
        )}
      >
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-ink">{title}</h3>
            {description ? (
              <p className="mt-0.5 text-xs text-ink-secondary">{description}</p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="rounded p-1 text-ink-muted hover:bg-hover hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="max-h-[75vh] overflow-y-auto px-5 py-4">{children}</div>
        {footer ? (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-3">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel = "Confirm",
  destructive = false,
  loading = false,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  description: string;
  confirmLabel?: string;
  destructive?: boolean;
  loading?: boolean;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={loading}>
            Cancel
          </Button>
          <Button
            variant={destructive ? "destructive" : "primary"}
            onClick={onConfirm}
            disabled={loading}
          >
            {loading ? "Processing…" : confirmLabel}
          </Button>
        </>
      }
    >
      <p className="text-xs leading-relaxed text-ink-secondary">
        This action will be recorded in the GTA PBX audit log with your user identity and request
        correlation ID.
      </p>
    </Modal>
  );
}
