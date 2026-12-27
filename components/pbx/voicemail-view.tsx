"use client";

import { useState } from "react";
import { CheckCircle2, Circle, RefreshCw, Trash2, Voicemail } from "lucide-react";
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  Select,
  TableContainer,
} from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";

export interface VoicemailDto {
  id: string;
  storageId: string;
  mailbox: string;
  folder: string;
  callerNumber: string;
  callerName: string | null;
  durationSeconds: number;
  fileSizeBytes: number;
  isListened: boolean;
  listenedAt: string | null;
  recordedAt: string;
  streamUrl: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function VoicemailView({
  initialVoicemails,
  canReadAll,
  canDelete,
  assignedExtension,
}: {
  initialVoicemails: VoicemailDto[];
  canReadAll: boolean;
  canDelete: boolean;
  assignedExtension: string | null;
}) {
  const { pushToast } = useToast();
  const [messages, setMessages] = useState<VoicemailDto[]>(initialVoicemails);
  const [folderFilter, setFolderFilter] = useState<string>("ALL");
  const [mailboxFilter, setMailboxFilter] = useState<string>("ALL");
  const [refreshing, setRefreshing] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<VoicemailDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  const mailboxes = Array.from(new Set(messages.map((m) => m.mailbox))).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  );

  const filtered = messages.filter((m) => {
    if (folderFilter !== "ALL" && m.folder !== folderFilter) return false;
    if (canReadAll && mailboxFilter !== "ALL" && m.mailbox !== mailboxFilter) return false;
    return true;
  });

  const unreadCount = filtered.filter((m) => !m.isListened).length;

  const reload = async () => {
    setRefreshing(true);
    try {
      const res = await fetch("/api/v1/voicemails", { cache: "no-store" });
      const body = (await res.json()) as { ok?: boolean; data?: { voicemails: VoicemailDto[] } };
      if (body.ok && body.data) setMessages(body.data.voicemails);
    } finally {
      setRefreshing(false);
    }
  };

  const toggleListened = async (vm: VoicemailDto) => {
    const res = await fetch(`/api/v1/voicemails/${vm.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isListened: !vm.isListened }),
    });
    if (res.ok) {
      setMessages((prev) =>
        prev.map((m) => (m.id === vm.id ? { ...m, isListened: !vm.isListened } : m)),
      );
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/v1/voicemails/${deleteTarget.id}`, { method: "DELETE" });
      const body = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !body.ok) {
        throw new Error(body.error?.message ?? "Failed to delete voicemail.");
      }
      setMessages((prev) => prev.filter((m) => m.id !== deleteTarget.id));
      pushToast({ variant: "success", title: "Voicemail permanently deleted" });
      setDeleteTarget(null);
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Delete failed",
        description: err instanceof Error ? err.message : "Could not delete voicemail",
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-ink">Voicemail Inbox</h1>
            {unreadCount > 0 ? <Badge tone="accent">{unreadCount} unread</Badge> : null}
          </div>
          <p className="mt-0.5 text-sm text-ink-secondary">
            {canReadAll
              ? "Authorized company-wide voicemail playback with HTTP Range streaming and access auditing."
              : assignedExtension
                ? `Scoped to your assigned mailbox (${assignedExtension}) with audited streaming.`
                : "No extension is currently assigned to your account."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canReadAll && mailboxes.length > 0 ? (
            <Select
              aria-label="Filter mailbox"
              value={mailboxFilter}
              onChange={(e) => setMailboxFilter(e.target.value)}
              className="h-8 w-36 text-xs"
            >
              <option value="ALL">All Mailboxes</option>
              {mailboxes.map((mb) => (
                <option key={mb} value={mb}>
                  Box {mb}
                </option>
              ))}
            </Select>
          ) : null}
          <Select
            aria-label="Filter folder"
            value={folderFilter}
            onChange={(e) => setFolderFilter(e.target.value)}
            className="h-8 w-32 text-xs"
          >
            <option value="ALL">All Folders</option>
            <option value="INBOX">INBOX</option>
            <option value="Old">Old</option>
          </Select>
          <Button variant="outline" size="sm" onClick={reload} disabled={refreshing}>
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Sync Spool
          </Button>
        </div>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={<Voicemail className="h-5 w-5" />}
          title="No voicemail messages found"
          description="Voicemails deposited in Asterisk mailboxes appear here automatically when synced. Every playback is authorized server-side and recorded in the audit log."
        />
      ) : (
        <TableContainer>
          <table className="w-full min-w-[760px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border bg-subtle/60 text-xs uppercase tracking-wider text-ink-muted">
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">Mailbox</th>
                <th className="px-4 py-2.5 font-medium">Caller</th>
                <th className="px-4 py-2.5 font-medium">Recorded</th>
                <th className="px-4 py-2.5 font-medium">Protected Playback</th>
                <th className="px-4 py-2.5 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filtered.map((vm) => (
                <tr key={vm.id} className="hover:bg-hover/60">
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => toggleListened(vm)}
                      className="inline-flex items-center gap-1.5 text-xs text-ink-secondary hover:text-ink"
                      title={vm.isListened ? "Mark unread" : "Mark listened"}
                    >
                      {vm.isListened ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                      ) : (
                        <Circle className="h-4 w-4 text-accent" />
                      )}
                      <span>{vm.isListened ? "Read" : "New"}</span>
                    </button>
                  </td>
                  <td className="px-4 py-3">
                    <span className="font-mono font-medium text-ink">{vm.mailbox}</span>
                    <div className="text-[11px] text-ink-muted">{vm.folder}</div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium text-ink">{vm.callerNumber}</div>
                    {vm.callerName ? (
                      <div className="text-xs text-ink-muted">{vm.callerName}</div>
                    ) : null}
                  </td>
                  <td className="px-4 py-3 text-xs text-ink-secondary">
                    <div>{new Date(vm.recordedAt).toLocaleString()}</div>
                    <div className="text-ink-muted">
                      {vm.durationSeconds}s · {formatBytes(vm.fileSizeBytes)}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <audio
                      controls
                      preload="none"
                      src={vm.streamUrl}
                      className="h-8 w-56 max-w-full"
                    />
                  </td>
                  <td className="px-4 py-3 text-right">
                    {canDelete ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Delete voicemail ${vm.storageId}`}
                        onClick={() => setDeleteTarget(vm)}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-red-600 dark:text-red-400" />
                      </Button>
                    ) : (
                      <span className="text-xs text-ink-muted">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableContainer>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="Delete voicemail message?"
        description="Permanently removes the voicemail audio file from Asterisk storage and marks the record deleted in the audit log."
        confirmLabel="Delete Voicemail"
        destructive
        loading={deleting}
      />
    </div>
  );
}
