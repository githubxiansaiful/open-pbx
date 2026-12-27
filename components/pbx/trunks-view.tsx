"use client";

import { useState, type FormEvent } from "react";
import { Network, Plus, RefreshCw, ShieldAlert, Trash2 } from "lucide-react";
import type { AgentConfigValidationDto } from "@/server/pbx-client";
import {
  Badge,
  Button,
  Card,
  CardContent,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Input,
  Label,
  Modal,
  Select,
  Switch,
  TableContainer,
} from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";
import { ConfigSyncBar } from "./config-sync-bar";

export interface TrunkRowDto {
  id: string;
  name: string;
  slug: string;
  providerType: "SIMULATED_LOCAL" | "SIP_REGISTER" | "SIP_IP_AUTH";
  host: string;
  port: number;
  transport: string;
  username: string | null;
  hasSecret: boolean;
  secretMasked: string | null;
  fromDomain: string | null;
  outboundCallerId: string | null;
  callerIdPolicy: "FORCE_TRUNK" | "TRUNK_DEFAULT" | "EXTENSION_CID";
  matchIp: string | null;
  maxChannels: number;
  enabled: boolean;
  version: number;
  inboundRouteCount: number;
  outboundRouteCount: number;
  liveStatus: string;
}

export function TrunksView({
  initialTrunks,
  initialValidation,
  initialAgentReachable,
  canWrite,
}: {
  initialTrunks: TrunkRowDto[];
  initialValidation: AgentConfigValidationDto | null;
  initialAgentReachable: boolean;
  canWrite: boolean;
}) {
  const { pushToast } = useToast();
  const [trunks, setTrunks] = useState<TrunkRowDto[]>(initialTrunks);
  const [validation, setValidation] = useState<AgentConfigValidationDto | null>(initialValidation);
  const [agentReachable, setAgentReachable] = useState(initialAgentReachable);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Create modal
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [providerType, setProviderType] = useState<"SIMULATED_LOCAL" | "SIP_REGISTER" | "SIP_IP_AUTH">("SIMULATED_LOCAL");
  const [host, setHost] = useState("host.docker.internal");
  const [port, setPort] = useState("5080");
  const [username, setUsername] = useState("");
  const [secret, setSecret] = useState("");
  const [outboundCallerId, setOutboundCallerId] = useState("14165550100");
  const [callerIdPolicy, setCallerIdPolicy] = useState<"FORCE_TRUNK" | "TRUNK_DEFAULT" | "EXTENSION_CID">("FORCE_TRUNK");
  const [matchIp, setMatchIp] = useState("172.29.40.1");
  const [maxChannels, setMaxChannels] = useState("5");
  const [enabled, setEnabled] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<TrunkRowDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  const reloadAll = async () => {
    setRefreshing(true);
    setError(null);
    try {
      const [tRes, rRes] = await Promise.all([
        fetch("/api/v1/trunks", { cache: "no-store" }),
        fetch("/api/v1/config/revisions", { cache: "no-store" }),
      ]);
      const tBody = (await tRes.json()) as {
        ok?: boolean;
        data?: { agentReachable: boolean; trunks: TrunkRowDto[] };
      };
      const rBody = (await rRes.json()) as {
        ok?: boolean;
        data?: { agentReachable: boolean; validation: AgentConfigValidationDto | null };
      };
      if (tBody.ok && tBody.data) {
        setTrunks(tBody.data.trunks);
        setAgentReachable(tBody.data.agentReachable);
      }
      if (rBody.ok && rBody.data) {
        setValidation(rBody.data.validation);
      }
    } finally {
      setRefreshing(false);
    }
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/v1/trunks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          slug: slug.trim().toLowerCase(),
          providerType,
          host: host.trim(),
          port: Number(port),
          transport: "udp",
          username: username.trim() || undefined,
          secret: secret.trim() || undefined,
          outboundCallerId: outboundCallerId.trim() || undefined,
          callerIdPolicy,
          matchIp: matchIp.trim() || undefined,
          maxChannels: Number(maxChannels),
          enabled,
        }),
      });
      const body = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !body.ok) {
        throw new Error(body.error?.message ?? "Failed to create trunk.");
      }
      setCreateOpen(false);
      setName("");
      setSlug("");
      setUsername("");
      setSecret("");
      pushToast({
        variant: "success",
        title: "Trunk profile saved",
        description: "Click Apply to Asterisk to activate the PJSIP trunk endpoint.",
      });
      await reloadAll();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not create trunk.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/trunks/${deleteTarget.id}`, { method: "DELETE" });
      const body = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !body.ok) {
        throw new Error(body.error?.message ?? "Delete blocked.");
      }
      pushToast({ variant: "success", title: `Trunk '${deleteTarget.name}' deleted` });
      setDeleteTarget(null);
      await reloadAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Delete failed";
      setError(msg);
      pushToast({ variant: "error", title: "Cannot delete trunk", description: msg });
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">SIP Trunks</h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Manage carrier &amp; simulated local SIP trunk profiles, Caller ID policies, and
            channel concurrency caps. Secrets are encrypted and never exposed.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={reloadAll} disabled={refreshing}>
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          {canWrite ? (
            <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4" />
              New trunk
            </Button>
          ) : (
            <Badge tone="neutral">Read-only</Badge>
          )}
        </div>
      </div>

      <ConfigSyncBar
        agentReachable={agentReachable}
        validation={validation}
        canWrite={canWrite}
        onSynced={reloadAll}
      />

      {error ? <ErrorState description={error} /> : null}

      {trunks.length === 0 ? (
        <EmptyState
          icon={<Network className="h-5 w-5" />}
          title="No SIP trunks configured"
          description="Local calls work without a trunk. Add a Simulated Local trunk profile for lab routing validation, or configure an approved SIP provider only when authorized."
          action={
            canWrite ? (
              <Button variant="outline" size="sm" onClick={() => setCreateOpen(true)}>
                <Plus className="h-3.5 w-3.5" />
                Add simulated trunk
              </Button>
            ) : undefined
          }
        />
      ) : (
        <TableContainer>
          <table className="w-full min-w-[780px] text-left text-xs">
            <thead className="border-b border-border bg-subtle/60 text-ink-secondary">
              <tr>
                <th className="px-4 py-3 font-medium">Trunk / Slug</th>
                <th className="px-4 py-3 font-medium">Type</th>
                <th className="px-4 py-3 font-medium">SIP Target</th>
                <th className="px-4 py-3 font-medium">Caller ID Policy</th>
                <th className="px-4 py-3 font-medium">Auth / Secret</th>
                <th className="px-4 py-3 font-medium">Max Ch.</th>
                <th className="px-4 py-3 font-medium">Routes</th>
                {canWrite ? <th className="px-4 py-3 text-right font-medium">Actions</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {trunks.map((t) => (
                <tr key={t.id} className="hover:bg-hover/60">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-ink">{t.name}</span>
                      {!t.enabled ? <Badge tone="neutral">Disabled</Badge> : null}
                    </div>
                    <div className="font-mono text-[11px] text-ink-muted">trunk-{t.slug}</div>
                  </td>
                  <td className="px-4 py-3">
                    <Badge tone={t.providerType === "SIMULATED_LOCAL" ? "accent" : "neutral"}>
                      {t.providerType}
                    </Badge>
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-ink-secondary">
                    {t.host}:{t.port} ({t.transport})
                  </td>
                  <td className="px-4 py-3 text-ink-secondary">
                    <div className="font-mono text-[11px]">{t.callerIdPolicy}</div>
                    {t.outboundCallerId ? (
                      <div className="font-mono text-[10px] text-ink-muted">
                        CID: {t.outboundCallerId}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-ink-muted">
                    {t.hasSecret ? `${t.username ?? "auth"} · ${t.secretMasked}` : "IP / Local Peer"}
                  </td>
                  <td className="px-4 py-3 font-mono text-ink-secondary">{t.maxChannels}</td>
                  <td className="px-4 py-3 text-ink-secondary">
                    {t.inboundRouteCount} in / {t.outboundRouteCount} out
                  </td>
                  {canWrite ? (
                    <td className="px-4 py-3 text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Delete trunk ${t.name}`}
                        onClick={() => setDeleteTarget(t)}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-red-600 dark:text-red-400" />
                      </Button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </TableContainer>
      )}

      <Card>
        <CardContent className="flex items-start gap-3 text-xs text-ink-secondary">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <p className="leading-relaxed">
            <span className="font-medium text-ink">Toll Fraud &amp; Lab Safety Guardrail:</span> Do
            not connect real PSTN trunks or place paid calls without explicit approval. Use{" "}
            <span className="font-mono">SIMULATED_LOCAL</span> profiles against local test SIP peers
            and keep extension outbound permissions at <span className="font-mono">INTERNAL_ONLY</span>{" "}
            by default.
          </p>
        </CardContent>
      </Card>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Add SIP trunk profile"
        description="Secrets are encrypted with AES-256-GCM at rest and masked in all API responses."
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateOpen(false)} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" form="trunk-form" variant="primary" disabled={submitting}>
              {submitting ? "Saving…" : "Create trunk"}
            </Button>
          </>
        }
      >
        <form id="trunk-form" onSubmit={handleCreate} className="space-y-3.5">
          {formError ? <ErrorState title="Validation error" description={formError} /> : null}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="t-name">Trunk Name</Label>
              <Input
                id="t-name"
                required
                placeholder="Simulated Lab Carrier"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label
                htmlFor="t-slug"
                tooltip="Lowercase PJSIP identifier (3–24 chars). Asterisk creates endpoint trunk-<slug>."
              >
                PJSIP Slug
              </Label>
              <Input
                id="t-slug"
                required
                placeholder="sim-carrier-1"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="t-type">Provider Mode</Label>
              <Select
                id="t-type"
                value={providerType}
                onChange={(e) =>
                  setProviderType(
                    e.target.value as "SIMULATED_LOCAL" | "SIP_REGISTER" | "SIP_IP_AUTH",
                  )
                }
              >
                <option value="SIMULATED_LOCAL">Simulated Local Lab</option>
                <option value="SIP_IP_AUTH">SIP IP Auth</option>
                <option value="SIP_REGISTER">SIP Registration</option>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="t-host">SIP Host / IP</Label>
              <Input
                id="t-host"
                required
                value={host}
                onChange={(e) => setHost(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="t-port">SIP Port</Label>
              <Input
                id="t-port"
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={(e) => setPort(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="t-user">Auth Username (optional)</Label>
              <Input
                id="t-user"
                placeholder="Optional for local/IP auth"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="t-secret">Auth Secret (optional, 12+ chars)</Label>
              <Input
                id="t-secret"
                type="password"
                placeholder="Stored encrypted & masked"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="t-cid">Outbound Caller ID</Label>
              <Input
                id="t-cid"
                placeholder="14165550100"
                value={outboundCallerId}
                onChange={(e) => setOutboundCallerId(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="t-cid-pol">Caller ID Policy</Label>
              <Select
                id="t-cid-pol"
                value={callerIdPolicy}
                onChange={(e) =>
                  setCallerIdPolicy(
                    e.target.value as "FORCE_TRUNK" | "TRUNK_DEFAULT" | "EXTENSION_CID",
                  )
                }
              >
                <option value="FORCE_TRUNK">Force Trunk CID</option>
                <option value="TRUNK_DEFAULT">Trunk Default</option>
                <option value="EXTENSION_CID">Use Extension CID</option>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label
                htmlFor="t-maxch"
                tooltip="Concurrent call ceiling enforced in Asterisk dialplan via GROUP_COUNT."
              >
                Max Channels
              </Label>
              <Input
                id="t-maxch"
                type="number"
                min={1}
                max={500}
                value={maxChannels}
                onChange={(e) => setMaxChannels(e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label
              htmlFor="t-match"
              tooltip="Source IP/CIDR for inbound PJSIP identify matching (use 172.29.40.1 for host-local simulated peers in Docker Desktop)."
            >
              Inbound Identify Match IP/CIDR (optional)
            </Label>
            <Input
              id="t-match"
              placeholder="172.29.40.1"
              value={matchIp}
              onChange={(e) => setMatchIp(e.target.value)}
            />
          </div>

          <div className="flex items-center justify-between rounded-md border border-border p-3">
            <Label htmlFor="t-enabled">Trunk Enabled</Label>
            <Switch
              id="t-enabled"
              ariaLabel="Trunk Enabled"
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title={`Delete trunk '${deleteTarget?.name ?? ""}'?`}
        description="Deletion is blocked if any inbound or outbound route still references this trunk."
        confirmLabel="Delete trunk"
        destructive
        loading={deleting}
      />
    </div>
  );
}
