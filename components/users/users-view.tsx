"use client";

import { useState, type FormEvent } from "react";
import { Plus, Search, Shield, UserCheck, UserX } from "lucide-react";
import { ROLE_DESCRIPTIONS, type RoleName } from "@/lib/rbac";
import { formatDateTimeInTz } from "@/lib/utils";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Input,
  Label,
  Modal,
  Select,
  TableContainer,
} from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";

export interface CompanyUserRow {
  id: string;
  email: string;
  displayName: string;
  role: RoleName;
  extensionNumber: string | null;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

const ROLES: RoleName[] = ["ADMIN", "MANAGER", "AGENT", "AUDITOR"];

export function UsersView({
  initialUsers,
  canManage,
  currentUserId,
  timezone,
}: {
  initialUsers: CompanyUserRow[];
  canManage: boolean;
  currentUserId: string;
  timezone: string;
}) {
  const { pushToast } = useToast();
  const [users, setUsers] = useState<CompanyUserRow[]>(initialUsers);
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<string>("ALL");
  const [error, setError] = useState<string | null>(null);

  // Create modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [newEmail, setNewEmail] = useState("");
  const [newName, setNewName] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState<RoleName>("AGENT");
  const [newExtension, setNewExtension] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Confirm status/role mutation
  const [pendingAction, setPendingAction] = useState<{
    user: CompanyUserRow;
    updates: { isActive?: boolean; role?: RoleName };
    title: string;
    description: string;
    destructive: boolean;
  } | null>(null);
  const [mutating, setMutating] = useState(false);

  const filtered = users.filter((u) => {
    if (roleFilter !== "ALL" && u.role !== roleFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        u.email.toLowerCase().includes(q) ||
        u.displayName.toLowerCase().includes(q) ||
        (u.extensionNumber ?? "").includes(q)
      );
    }
    return true;
  });

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    setCreating(true);
    try {
      const res = await fetch("/api/v1/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: newEmail.trim(),
          displayName: newName.trim(),
          password: newPassword,
          role: newRole,
          extensionNumber: newExtension.trim() || undefined,
        }),
      });
      const body = (await res.json()) as {
        ok?: boolean;
        data?: CompanyUserRow;
        error?: { message?: string };
      };
      if (!res.ok || !body.ok || !body.data) {
        throw new Error(body.error?.message ?? "Failed to create user");
      }
      setUsers((prev) => [...prev, body.data!]);
      setCreateOpen(false);
      setNewEmail("");
      setNewName("");
      setNewPassword("");
      setNewRole("AGENT");
      setNewExtension("");
      pushToast({
        variant: "success",
        title: "User created",
        description: `${body.data.displayName} (${body.data.role}) added.`,
      });
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Failed to create user");
    } finally {
      setCreating(false);
    }
  };

  const handleConfirmMutation = async () => {
    if (!pendingAction) return;
    setMutating(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/users/${pendingAction.user.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(pendingAction.updates),
      });
      const body = (await res.json()) as {
        ok?: boolean;
        data?: CompanyUserRow;
        error?: { message?: string };
      };
      if (!res.ok || !body.ok || !body.data) {
        throw new Error(body.error?.message ?? "Failed to update user");
      }
      setUsers((prev) => prev.map((u) => (u.id === body.data!.id ? body.data! : u)));
      pushToast({
        variant: "success",
        title: "User updated",
        description: `${body.data.displayName} updated and audited.`,
      });
      setPendingAction(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Update failed";
      setError(msg);
      pushToast({ variant: "error", title: "Update failed", description: msg });
      setPendingAction(null);
    } finally {
      setMutating(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Users &amp; Roles</h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Manage console operators and server-enforced RBAC permissions.
          </p>
        </div>
        {canManage ? (
          <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" />
            Add user
          </Button>
        ) : (
          <Badge tone="neutral">Read-only view</Badge>
        )}
      </div>

      {error ? <ErrorState description={error} /> : null}

      {/* Filter Bar */}
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
        <div className="relative flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-ink-muted" />
          <Input
            aria-label="Search users"
            placeholder="Search by name, email, or ext…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
        <div className="w-full sm:w-44">
          <Select
            aria-label="Filter by role"
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
          >
            <option value="ALL">All roles</option>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_DESCRIPTIONS[r].label}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {/* Users Table */}
      {filtered.length === 0 ? (
        <EmptyState
          icon={<Shield className="h-5 w-5" />}
          title="No matching users"
          description="Try adjusting your search or role filter."
        />
      ) : (
        <TableContainer>
          <table className="w-full min-w-[700px] text-left text-xs">
            <thead className="border-b border-border bg-subtle/60 text-ink-secondary">
              <tr>
                <th className="px-4 py-3 font-medium">User</th>
                <th className="px-4 py-3 font-medium">Role</th>
                <th className="px-4 py-3 font-medium">Extension</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Last Sign-in</th>
                {canManage ? <th className="px-4 py-3 text-right font-medium">Actions</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filtered.map((user) => (
                <tr key={user.id} className="hover:bg-hover/60">
                  <td className="px-4 py-3">
                    <div className="font-medium text-ink">
                      {user.displayName}
                      {user.id === currentUserId ? (
                        <span className="ml-1.5 text-[11px] font-normal text-ink-muted">(you)</span>
                      ) : null}
                    </div>
                    <div className="text-ink-muted">{user.email}</div>
                  </td>
                  <td className="px-4 py-3">
                    {canManage ? (
                      <Select
                        aria-label={`Change role for ${user.displayName}`}
                        value={user.role}
                        className="h-8 w-36 text-xs"
                        onChange={(e) => {
                          const nextRole = e.target.value as RoleName;
                          if (nextRole === user.role) return;
                          setPendingAction({
                            user,
                            updates: { role: nextRole },
                            title: `Change role for ${user.displayName}?`,
                            description: `Update role from ${user.role} to ${nextRole}. Permissions take effect immediately on the next request.`,
                            destructive: nextRole !== "ADMIN" && user.role === "ADMIN",
                          });
                        }}
                      >
                        {ROLES.map((r) => (
                          <option key={r} value={r}>
                            {ROLE_DESCRIPTIONS[r].label}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <Badge tone={user.role === "ADMIN" ? "accent" : "neutral"}>
                        {ROLE_DESCRIPTIONS[user.role].label}
                      </Badge>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-ink-secondary">
                    {user.extensionNumber ?? "—"}
                  </td>
                  <td className="px-4 py-3">
                    <Badge tone={user.isActive ? "ok" : "err"} dot>
                      {user.isActive ? "Active" : "Disabled"}
                    </Badge>
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-ink-muted">
                    {formatDateTimeInTz(user.lastLoginAt, timezone)}
                  </td>
                  {canManage ? (
                    <td className="px-4 py-3 text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setPendingAction({
                            user,
                            updates: { isActive: !user.isActive },
                            title: user.isActive
                              ? `Disable ${user.displayName}?`
                              : `Reactivate ${user.displayName}?`,
                            description: user.isActive
                              ? "Disabling this account immediately revokes all active console sessions."
                              : "Reactivating allows this operator to sign in again.",
                            destructive: user.isActive,
                          })
                        }
                      >
                        {user.isActive ? (
                          <>
                            <UserX className="h-3.5 w-3.5" />
                            Disable
                          </>
                        ) : (
                          <>
                            <UserCheck className="h-3.5 w-3.5" />
                            Enable
                          </>
                        )}
                      </Button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </TableContainer>
      )}

      {/* Role Reference Matrix */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Role-Based Access Control (RBAC) Matrix</CardTitle>
            <CardDescription>
              All role checks are enforced server-side on every API route and protected page.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {ROLES.map((r) => (
              <div key={r} className="rounded-md border border-border bg-canvas p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-ink">
                    {ROLE_DESCRIPTIONS[r].label}
                  </span>
                  <Badge tone={r === "ADMIN" ? "accent" : "neutral"}>{r}</Badge>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-ink-secondary">
                  {ROLE_DESCRIPTIONS[r].summary}
                </p>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Create User Modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Add console user"
        description="Create a new user account with a strong password (minimum 12 characters)."
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateOpen(false)} disabled={creating}>
              Cancel
            </Button>
            <Button type="submit" form="create-user-form" variant="primary" disabled={creating}>
              {creating ? "Creating…" : "Create user"}
            </Button>
          </>
        }
      >
        <form id="create-user-form" onSubmit={handleCreate} className="space-y-3.5">
          {createError ? <ErrorState title="Unable to create user" description={createError} /> : null}
          <div className="space-y-1.5">
            <Label htmlFor="new-name">Display name</Label>
            <Input
              id="new-name"
              required
              placeholder="Jordan Patel"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-email">Email address</Label>
            <Input
              id="new-email"
              type="email"
              required
              placeholder="jordan@gtapbx.local"
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-password">Temporary password (12+ chars)</Label>
            <Input
              id="new-password"
              type="password"
              required
              minLength={12}
              placeholder="Minimum 12 characters"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="new-role">Role</Label>
              <Select
                id="new-role"
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as RoleName)}
              >
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_DESCRIPTIONS[r].label}
                  </option>
                ))}
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label
                htmlFor="new-ext"
                tooltip="Optional extension assignment used to scope Agent calls and voicemail."
              >
                Extension (optional)
              </Label>
              <Input
                id="new-ext"
                placeholder="e.g. 101"
                value={newExtension}
                onChange={(e) => setNewExtension(e.target.value)}
              />
            </div>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={pendingAction !== null}
        onClose={() => setPendingAction(null)}
        onConfirm={handleConfirmMutation}
        title={pendingAction?.title ?? ""}
        description={pendingAction?.description ?? ""}
        confirmLabel="Confirm change"
        destructive={pendingAction?.destructive ?? false}
        loading={mutating}
      />
    </div>
  );
}
