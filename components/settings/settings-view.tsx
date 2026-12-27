"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Save, ShieldAlert } from "lucide-react";
import { COMMON_TIMEZONES, formatDateTimeInTz } from "@/lib/utils";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  ErrorState,
  Input,
  Label,
  Select,
  Switch,
} from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";

export interface CompanySettingsDto {
  id: string;
  slug: string;
  name: string;
  timezone: string;
  recordingEnabled: boolean;
  recordingConsentRequired: boolean;
  retentionDays: number;
  sessionTtlHours: number;
  version: number;
  updatedAt: string;
}

export function SettingsView({
  initialSettings,
  canEdit,
  role,
}: {
  initialSettings: CompanySettingsDto;
  canEdit: boolean;
  role: string;
}) {
  const router = useRouter();
  const { pushToast } = useToast();
  const [settings, setSettings] = useState(initialSettings);
  const [name, setName] = useState(initialSettings.name);
  const [timezone, setTimezone] = useState(initialSettings.timezone);
  const [recordingEnabled, setRecordingEnabled] = useState(initialSettings.recordingEnabled);
  const [recordingConsentRequired, setRecordingConsentRequired] = useState(
    initialSettings.recordingConsentRequired,
  );
  const [retentionDays, setRetentionDays] = useState(String(initialSettings.retentionDays));
  const [sessionTtlHours, setSessionTtlHours] = useState(String(initialSettings.sessionTtlHours));

  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const isDirty =
    name !== settings.name ||
    timezone !== settings.timezone ||
    recordingEnabled !== settings.recordingEnabled ||
    recordingConsentRequired !== settings.recordingConsentRequired ||
    Number(retentionDays) !== settings.retentionDays ||
    Number(sessionTtlHours) !== settings.sessionTtlHours;

  const performSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          timezone: timezone.trim(),
          recordingEnabled,
          recordingConsentRequired,
          retentionDays: Number(retentionDays),
          sessionTtlHours: Number(sessionTtlHours),
          version: settings.version,
        }),
      });
      const body = (await res.json()) as {
        ok?: boolean;
        data?: CompanySettingsDto;
        error?: { message?: string };
      };
      if (!res.ok || !body.ok || !body.data) {
        throw new Error(body.error?.message ?? "Failed to update settings");
      }
      setSettings(body.data);
      setName(body.data.name);
      setTimezone(body.data.timezone);
      setRecordingEnabled(body.data.recordingEnabled);
      setRecordingConsentRequired(body.data.recordingConsentRequired);
      setRetentionDays(String(body.data.retentionDays));
      setSessionTtlHours(String(body.data.sessionTtlHours));
      setConfirmOpen(false);
      pushToast({
        variant: "success",
        title: "Settings saved",
        description: `Updated to revision v${body.data.version} and recorded in the audit log.`,
      });
      router.refresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not save settings";
      setError(msg);
      setConfirmOpen(false);
      pushToast({ variant: "error", title: "Save failed", description: msg });
    } finally {
      setSaving(false);
    }
  };

  const handleRequestSave = () => {
    setError(null);
    const ret = Number(retentionDays);
    const ttl = Number(sessionTtlHours);
    if (name.trim().length < 2) {
      setError("Company name must be at least 2 characters.");
      return;
    }
    if (!Number.isInteger(ret) || ret < 7 || ret > 3650) {
      setError("Retention days must be a whole number between 7 and 3650.");
      return;
    }
    if (!Number.isInteger(ttl) || ttl < 1 || ttl > 168) {
      setError("Session timeout must be a whole number between 1 and 168 hours.");
      return;
    }

    // Require explicit confirmation when enabling call recording or reducing session TTL
    if (recordingEnabled !== settings.recordingEnabled || ttl !== settings.sessionTtlHours) {
      setConfirmOpen(true);
      return;
    }
    void performSave();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Settings</h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Company identity, timezone, call recording compliance policy, and session security.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="neutral">Revision v{settings.version}</Badge>
          {!canEdit ? (
            <Badge tone="warn">Read-only ({role})</Badge>
          ) : (
            <Button
              variant="primary"
              size="sm"
              disabled={!isDirty || saving}
              onClick={handleRequestSave}
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? "Saving…" : "Save changes"}
            </Button>
          )}
        </div>
      </div>

      {error ? <ErrorState title="Validation or save error" description={error} /> : null}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* General Company Settings */}
        <Card>
          <CardHeader>
            <div>
              <CardTitle>General &amp; Timezone</CardTitle>
              <CardDescription>
                All timestamps are stored in UTC and formatted in the company business timezone.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="company-name">Company Name</Label>
              <Input
                id="company-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={!canEdit || saving}
              />
            </div>

            <div className="space-y-1.5">
              <Label
                htmlFor="company-tz"
                tooltip="Used for business hours schedules, DST transitions, and dashboard timestamp display. Database records always store UTC."
              >
                Business Timezone (IANA)
              </Label>
              <Select
                id="company-tz"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                disabled={!canEdit || saving}
              >
                {!COMMON_TIMEZONES.includes(timezone as (typeof COMMON_TIMEZONES)[number]) ? (
                  <option value={timezone}>{timezone}</option>
                ) : null}
                {COMMON_TIMEZONES.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </Select>
            </div>

            <div className="rounded-md border border-border bg-subtle/60 px-3 py-2.5 text-xs text-ink-secondary">
              Last updated: {formatDateTimeInTz(settings.updatedAt, settings.timezone)} (
              {settings.timezone})
            </div>
          </CardContent>
        </Card>

        {/* Compliance, Recording & Session Security */}
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Recording Policy &amp; Session Security</CardTitle>
              <CardDescription>
                Call recording is disabled by default until legal consent policies are verified.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-start justify-between gap-4 rounded-md border border-border p-3">
              <div>
                <Label
                  htmlFor="recording-enabled"
                  tooltip="Controls whether Asterisk MixMonitor recording policies may be activated in Phase 7. Keep disabled until consent announcements are reviewed."
                >
                  Allow Call Recording Policies
                </Label>
                <p className="mt-1 text-xs text-ink-secondary">
                  Review Canadian privacy and recording consent requirements before enabling.
                </p>
              </div>
              <Switch
                id="recording-enabled"
                ariaLabel="Allow Call Recording Policies"
                checked={recordingEnabled}
                onCheckedChange={setRecordingEnabled}
                disabled={!canEdit || saving}
              />
            </div>

            <div className="flex items-start justify-between gap-4 rounded-md border border-border p-3">
              <div>
                <Label htmlFor="recording-consent">Require Consent Announcement</Label>
                <p className="mt-1 text-xs text-ink-secondary">
                  Enforce an audible consent notice before recording starts on eligible calls.
                </p>
              </div>
              <Switch
                id="recording-consent"
                ariaLabel="Require Consent Announcement"
                checked={recordingConsentRequired}
                onCheckedChange={setRecordingConsentRequired}
                disabled={!canEdit || saving}
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label
                  htmlFor="retention-days"
                  tooltip="Number of days voicemails and recordings are retained before automated retention cleanup."
                >
                  Media Retention (Days)
                </Label>
                <Input
                  id="retention-days"
                  type="number"
                  min={7}
                  max={3650}
                  value={retentionDays}
                  onChange={(e) => setRetentionDays(e.target.value)}
                  disabled={!canEdit || saving}
                />
              </div>

              <div className="space-y-1.5">
                <Label
                  htmlFor="session-ttl"
                  tooltip="Duration in hours before newly issued management console sessions expire server-side."
                >
                  Session Timeout (Hours)
                </Label>
                <Input
                  id="session-ttl"
                  type="number"
                  min={1}
                  max={168}
                  value={sessionTtlHours}
                  onChange={(e) => setSessionTtlHours(e.target.value)}
                  disabled={!canEdit || saving}
                />
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Emergency Calling & Lab Notice */}
      <Card>
        <CardContent className="flex items-start gap-3">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="text-xs leading-relaxed text-ink-secondary">
            <span className="font-medium text-ink">Emergency Calling Notice:</span> This local lab
            installation does not support emergency calling (911/E911). Production deployments must
            configure provider-verified emergency routing and location registration before offering
            voice service.
          </div>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={performSave}
        title="Confirm security or recording policy change"
        description="You are modifying call recording or session timeout policy settings for this company. Confirm to apply and record this change."
        confirmLabel="Apply policy change"
        loading={saving}
      />
    </div>
  );
}
