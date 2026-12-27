"use client";

import { useState } from "react";
import { FileSearch, RefreshCw, Search } from "lucide-react";
import { formatDateTimeInTz } from "@/lib/utils";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Input,
  Select,
  TableContainer,
} from "@/components/ui/primitives";

export interface AuditEntryDto {
  id: string;
  actorEmail: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  result: string;
  correlationId: string;
  ipAddress: string | null;
  metadata: unknown;
  createdAt: string;
}

export function AuditView({
  initialItems,
  initialNextCursor,
  timezone,
}: {
  initialItems: AuditEntryDto[];
  initialNextCursor: string | null;
  timezone: string;
}) {
  const [items, setItems] = useState<AuditEntryDto[]>(initialItems);
  const [nextCursor, setNextCursor] = useState<string | null>(initialNextCursor);
  const [query, setQuery] = useState("");
  const [resultFilter, setResultFilter] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchLogs = async (opts: { append?: boolean; cursor?: string | null }) => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ limit: "25" });
      if (query.trim()) params.set("q", query.trim());
      if (resultFilter) params.set("result", resultFilter);
      if (opts.append && opts.cursor) params.set("cursor", opts.cursor);

      const res = await fetch(`/api/v1/audit?${params.toString()}`, { cache: "no-store" });
      const body = (await res.json()) as {
        ok?: boolean;
        data?: { items: AuditEntryDto[]; nextCursor: string | null };
        error?: { message?: string };
      };
      if (!res.ok || !body.ok || !body.data) {
        throw new Error(body.error?.message ?? "Failed to fetch audit log");
      }
      setItems((prev) => (opts.append ? [...prev, ...body.data!.items] : body.data!.items));
      setNextCursor(body.data.nextCursor);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load audit entries");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Audit Log</h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Immutable record of sign-ins, RBAC updates, and configuration mutations. Secrets are
            automatically redacted.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={loading}
          onClick={() => fetchLogs({ append: false })}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      {error ? <ErrorState description={error} onRetry={() => fetchLogs({ append: false })} /> : null}

      {/* Filter Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void fetchLogs({ append: false });
        }}
        className="flex flex-col gap-2.5 sm:flex-row sm:items-center"
      >
        <div className="relative flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-ink-muted" />
          <Input
            aria-label="Search audit log"
            placeholder="Filter by action, actor, or correlation ID…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="pl-9"
          />
        </div>
        <div className="w-full sm:w-40">
          <Select
            aria-label="Filter by result"
            value={resultFilter}
            onChange={(e) => setResultFilter(e.target.value)}
          >
            <option value="">All results</option>
            <option value="SUCCESS">Success</option>
            <option value="FAILURE">Failure</option>
            <option value="DENIED">Denied</option>
          </Select>
        </div>
        <Button type="submit" variant="secondary" size="md" disabled={loading}>
          Apply filters
        </Button>
      </form>

      {items.length === 0 ? (
        <EmptyState
          icon={<FileSearch className="h-5 w-5" />}
          title="No matching audit events"
          description="No audit entries matched the current filter criteria."
        />
      ) : (
        <>
          <TableContainer>
            <table className="w-full min-w-[780px] text-left text-xs">
              <thead className="border-b border-border bg-subtle/60 text-ink-secondary">
                <tr>
                  <th className="px-4 py-3 font-medium">Timestamp ({timezone})</th>
                  <th className="px-4 py-3 font-medium">Action</th>
                  <th className="px-4 py-3 font-medium">Actor</th>
                  <th className="px-4 py-3 font-medium">Target</th>
                  <th className="px-4 py-3 font-medium">Result</th>
                  <th className="px-4 py-3 font-medium">Correlation ID</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {items.map((row) => (
                  <tr key={row.id} className="hover:bg-hover/60">
                    <td className="px-4 py-3 font-mono text-[11px] text-ink-muted whitespace-nowrap">
                      {formatDateTimeInTz(row.createdAt, timezone)}
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] font-medium text-ink">
                      {row.action}
                    </td>
                    <td className="px-4 py-3 text-ink-secondary">
                      {row.actorEmail ?? "system"}
                    </td>
                    <td className="px-4 py-3 text-ink-secondary">
                      <span>{row.targetType}</span>
                      {row.targetId ? (
                        <span className="ml-1 font-mono text-[10px] text-ink-muted">
                          {row.targetId.slice(0, 8)}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-3">
                      <Badge
                        tone={
                          row.result === "SUCCESS"
                            ? "ok"
                            : row.result === "DENIED"
                              ? "warn"
                              : "err"
                        }
                      >
                        {row.result}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 font-mono text-[10px] text-ink-muted">
                      {row.correlationId.slice(0, 12)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableContainer>

          {nextCursor ? (
            <div className="flex justify-center">
              <Button
                variant="outline"
                size="sm"
                disabled={loading}
                onClick={() => fetchLogs({ append: true, cursor: nextCursor })}
              >
                {loading ? "Loading…" : "Load older entries"}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
