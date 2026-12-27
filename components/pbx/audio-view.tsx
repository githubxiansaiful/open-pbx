"use client";

import { useState, type FormEvent } from "react";
import { FileAudio, Plus, RefreshCw, ShieldCheck, Trash2, Upload } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Input,
  Label,
  Modal,
  TableContainer,
} from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";

export interface AudioAssetDto {
  id: string;
  name: string;
  description: string | null;
  storageKey: string;
  originalFilename: string;
  mimeType: string;
  originalSizeBytes: number;
  convertedSizeBytes: number;
  durationMs: number;
  sampleRate: number;
  channels: number;
  sha256: string;
  usedByIvrCount: number;
  createdAt: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(ms: number): string {
  const sec = ms / 1000;
  return sec < 60 ? `${sec.toFixed(1)}s` : `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`;
}

export function AudioPromptsView({
  initialAssets,
  canWrite,
}: {
  initialAssets: AudioAssetDto[];
  canWrite: boolean;
}) {
  const { pushToast } = useToast();
  const [assets, setAssets] = useState<AudioAssetDto[]>(initialAssets);
  const [refreshing, setRefreshing] = useState(false);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<AudioAssetDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  const reloadAll = async () => {
    setRefreshing(true);
    try {
      const res = await fetch("/api/v1/audio", { cache: "no-store" });
      const body = (await res.json()) as { ok?: boolean; data?: { assets: AudioAssetDto[] } };
      if (body.ok && body.data) setAssets(body.data.assets);
    } finally {
      setRefreshing(false);
    }
  };

  const handleUpload = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      setFormError("Select a .wav audio file to upload.");
      return;
    }
    setFormError(null);
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append("name", name.trim());
      fd.append("description", description.trim());
      fd.append("file", selectedFile);

      const res = await fetch("/api/v1/audio", {
        method: "POST",
        body: fd,
      });
      const body = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !body.ok) {
        throw new Error(body.error?.message ?? "Failed to upload audio prompt.");
      }

      setUploadOpen(false);
      setName("");
      setDescription("");
      setSelectedFile(null);
      pushToast({
        variant: "success",
        title: "Audio prompt converted & stored",
        description: "Validated RIFF/WAV header and transcoded to Asterisk 8 kHz mono WAV + G.711 μ-law.",
      });
      await reloadAll();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/v1/audio/${deleteTarget.id}`, { method: "DELETE" });
      const body = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !body.ok) {
        throw new Error(body.error?.message ?? "Could not delete audio prompt.");
      }
      pushToast({ variant: "success", title: `Deleted "${deleteTarget.name}"` });
      setDeleteTarget(null);
      await reloadAll();
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Delete blocked",
        description: err instanceof Error ? err.message : "Delete failed",
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Audio Prompts</h1>
          <p className="mt-0.5 text-sm text-ink-secondary">
            Upload WAV announcements safely converted to Asterisk-native 8 kHz mono PCM WAV and G.711 μ-law.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={reloadAll} disabled={refreshing}>
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          {canWrite ? (
            <Button size="sm" onClick={() => setUploadOpen(true)}>
              <Plus className="h-4 w-4" />
              Upload Prompt
            </Button>
          ) : null}
        </div>
      </div>

      <Card>
        <CardHeader className="py-3">
          <CardTitle className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-ink-muted">
            <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            Safe Conversion Pipeline
          </CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-3 pt-0 text-xs text-ink-secondary sm:grid-cols-3">
          <div className="rounded-md border border-border bg-subtle/60 p-2.5">
            <p className="font-medium text-ink">Strict Validation</p>
            <p className="mt-0.5">RIFF/WAVE magic header check, max 5 MB, max 300s duration, zero shell execution.</p>
          </div>
          <div className="rounded-md border border-border bg-subtle/60 p-2.5">
            <p className="font-medium text-ink">Opaque Storage Keys</p>
            <p className="mt-0.5">Files are stored under random UUID keys mounted read-only into Asterisk sounds.</p>
          </div>
          <div className="rounded-md border border-border bg-subtle/60 p-2.5">
            <p className="font-medium text-ink">Reference Guarded</p>
            <p className="mt-0.5">Prompts attached to active IVR menus cannot be deleted until unassigned.</p>
          </div>
        </CardContent>
      </Card>

      {assets.length === 0 ? (
        <EmptyState
          icon={<FileAudio className="h-5 w-5" />}
          title="No custom audio prompts uploaded"
          description="Upload an uncompressed PCM WAV file for your IVR greetings, or use Asterisk built-in prompts."
          action={
            canWrite ? (
              <Button size="sm" onClick={() => setUploadOpen(true)}>
                <Upload className="h-4 w-4" />
                Upload First WAV Prompt
              </Button>
            ) : undefined
          }
        />
      ) : (
        <TableContainer>
          <table className="w-full min-w-[740px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border bg-subtle/60 text-xs uppercase tracking-wider text-ink-muted">
                <th className="px-4 py-2.5 font-medium">Prompt</th>
                <th className="px-4 py-2.5 font-medium">Format & Duration</th>
                <th className="px-4 py-2.5 font-medium">Preview</th>
                <th className="px-4 py-2.5 font-medium">Usage</th>
                {canWrite ? <th className="px-4 py-2.5 text-right font-medium">Actions</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {assets.map((a) => (
                <tr key={a.id} className="hover:bg-hover/60">
                  <td className="px-4 py-3">
                    <div className="font-medium text-ink">{a.name}</div>
                    <div className="text-xs text-ink-muted">
                      {a.originalFilename} · <span className="font-mono">{a.storageKey}</span>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs text-ink-secondary">
                    <div>
                      {a.sampleRate} Hz mono WAV + ULAW · {formatDuration(a.durationMs)}
                    </div>
                    <div className="text-ink-muted">
                      {formatBytes(a.originalSizeBytes)} → {formatBytes(a.convertedSizeBytes)}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <audio
                      controls
                      preload="none"
                      src={`/api/v1/audio/${a.id}`}
                      className="h-8 w-52 max-w-full"
                    />
                  </td>
                  <td className="px-4 py-3">
                    <Badge tone={a.usedByIvrCount > 0 ? "accent" : "neutral"}>
                      {a.usedByIvrCount} IVR{a.usedByIvrCount === 1 ? "" : "s"}
                    </Badge>
                  </td>
                  {canWrite ? (
                    <td className="px-4 py-3 text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setDeleteTarget(a)}
                        aria-label={`Delete ${a.name}`}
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

      <Modal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        title="Upload Audio Prompt"
        description="Accepts uncompressed PCM WAV (.wav) up to 5 MB. Automatically resampled to 8 kHz mono WAV + G.711 μ-law for Asterisk."
      >
        <form onSubmit={handleUpload} className="space-y-4">
          {formError ? <ErrorState title="Upload rejected" description={formError} /> : null}
          <div className="space-y-1.5">
            <Label htmlFor="audio-name">Prompt Name</Label>
            <Input
              id="audio-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Main Welcome Greeting"
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="audio-desc">Description (optional)</Label>
            <Input
              id="audio-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Press 1 for Sales, 2 for Support"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="audio-file">WAV Audio File (.wav, max 5 MB)</Label>
            <input
              id="audio-file"
              type="file"
              accept=".wav,audio/wav,audio/x-wav"
              onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
              required
              className="block w-full rounded-md border border-border bg-canvas px-3 py-2 text-xs text-ink file:mr-3 file:rounded file:border-0 file:bg-subtle file:px-2.5 file:py-1 file:text-xs file:font-medium file:text-ink"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setUploadOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={uploading}>
              <Upload className="h-4 w-4" />
              {uploading ? "Converting & Saving…" : "Upload & Convert"}
            </Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title={`Delete audio prompt "${deleteTarget?.name ?? ""}"?`}
        description="Removes the converted WAV and μ-law prompt files from storage. Deletion is blocked if referenced by any IVR menu."
        confirmLabel="Delete Prompt"
        destructive
        loading={deleting}
      />
    </div>
  );
}
