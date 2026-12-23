"use client";

/**
 * Users tab of the Superadmin account-management panel.
 * Tab người dùng của bảng quản lý tài khoản Superadmin.
 * Covers list/filter/pagination, create (local + OIDC), edit with OIDC
 * profile-only rules, disable/enable, remove, invite/reset credential links
 * and forced password change. Credential links are composed in the browser
 * (see CredentialLinkDialog) and destructive actions name the target account.
 * Bao gồm danh sách/lọc/phân trang, tạo (local + OIDC), sửa theo quy tắc chỉ
 * hồ sơ với OIDC, vô hiệu/kích hoạt, xóa, liên kết credentials mời/đặt lại và
 * ép đổi mật khẩu. Liên kết credentials được ghép trong trình duyệt (xem
 * CredentialLinkDialog); hành động hủy hoại nêu rõ tài khoản đích.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { accountsBase, AdminApiError, apiDelete, apiGet, apiGetPage, apiPatch, apiPost } from "./api";
import type { AdminAccountMutationResult, AdminAccountUserDto, AdminAccountCredentialLink, CompanyAuthModeSnapshot, PageMeta } from "./types";
import { ConfirmDialog } from "./confirm-dialog";
import { CredentialLinkDialog } from "./credential-link-dialog";
import { PaginationControls } from "./pagination-controls";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const PAGE_SIZE = 20;

/** Props for UsersTab. / Thuộc tính của UsersTab. */
export interface UsersTabProps {
  /** Company UUID from the route. / UUID công ty từ route. */
  companyUuid: string;
}

/** Dialog state for creating a user. / Trạng thái hộp thoại tạo người dùng. */
interface CreateDialogState {
  authType: "local" | "oidc";
  username: string;
  email: string;
  name: string;
  workspaceAdmin: boolean;
}

/** Pending destructive action on a user row. / Hành động hủy hoại đang chờ trên dòng người dùng. */
interface PendingRemove {
  user: AdminAccountUserDto;
}

/**
 * Render the users list and all user lifecycle actions.
 * Hiển thị danh sách người dùng và toàn bộ hành động vòng đời người dùng.
 */
export function UsersTab({ companyUuid }: UsersTabProps) {
  const t = useTranslations("admin.accountManagement");
  const usersUrl = `${accountsBase(companyUuid)}/users`;

  const [users, setUsers] = useState<AdminAccountUserDto[]>([]);
  const [meta, setMeta] = useState<PageMeta>({ page: 1, pageSize: PAGE_SIZE, total: 0 });
  const [page, setPage] = useState(1);
  const [kindFilter, setKindFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState<CreateDialogState>({
    authType: "local",
    username: "",
    email: "",
    name: "",
    workspaceAdmin: false,
  });
  const [editing, setEditing] = useState<AdminAccountUserDto | null>(null);
  const [editForm, setEditForm] = useState({ username: "", email: "", name: "", workspaceAdmin: false });
  const [pendingRemove, setPendingRemove] = useState<PendingRemove | null>(null);
  const [credentialLink, setCredentialLink] = useState<AdminAccountCredentialLink | null>(null);
  const [credentialLinkOpen, setCredentialLinkOpen] = useState(false);
  const [rowError, setRowError] = useState<{ uuid: string; message: string } | null>(null);
  const [busyUuid, setBusyUuid] = useState<string | null>(null);
  const submitting = useRef(false);
  // Auth-mode snapshot for BLOCKER-3: issuing the first local credential to an
  // OIDC-only account requires the company to have local auth enabled. The
  // backend remains the source of truth; this snapshot only gates the UI action.
  // Snapshot chế độ xác thực cho BLOCKER-3: cấp credential local đầu tiên cho
  // tài khoản chỉ-OIDC cần công ty bật xác thực local. Backend vẫn là nguồn sự
  // thật; snapshot này chỉ điều khiển nút trên UI.
  const [authModeSnapshot, setAuthModeSnapshot] = useState<CompanyAuthModeSnapshot | null>(null);

  /** Fetch one page of users with the current filters. / Tải một trang người dùng theo bộ lọc hiện tại. */
  const load = useCallback(
    async (targetPage: number) => {
      setLoading(true);
      setListError(null);
      try {
        const params = new URLSearchParams({ page: String(targetPage), pageSize: String(PAGE_SIZE) });
        if (kindFilter !== "all") params.set("kind", kindFilter);
        if (statusFilter !== "all") params.set("status", statusFilter);
        const result = await apiGetPage<AdminAccountUserDto>(`${usersUrl}?${params.toString()}`);
        setUsers(result.items);
        setMeta(result.meta);
        setPage(targetPage);
      } catch (err) {
        setListError(err instanceof AdminApiError ? err.message : t("errors.network"));
      } finally {
        setLoading(false);
      }
    },
    [kindFilter, statusFilter, t, usersUrl],
  );

  useEffect(() => {
    void load(1);
  }, [load]);

  // Fetch the company auth-mode snapshot once on mount so the first-credential
  // button can reflect the workspace local-auth toggle. Failure is non-fatal:
  // the backend rejects the issuance anyway when local auth is disabled.
  // Tải snapshot chế độ xác thực của công ty một lần khi mount để nút cấp
  // credential đầu tiên phản ánh công tắc xác thực local của workspace. Lỗi
  // không nghiêm trọng: backend vẫn từ chối nếu xác thực local bị tắt.
  useEffect(() => {
    let cancelled = false;
    apiGet<CompanyAuthModeSnapshot>(`/api/admin/companies/${encodeURIComponent(companyUuid)}/auth-mode`)
      .then((snapshot) => {
        if (!cancelled) setAuthModeSnapshot(snapshot);
      })
      .catch(() => {
        // Leave the snapshot null; the first-credential button stays hidden.
        // Giữ snapshot null; nút credential đầu tiên sẽ được ẩn.
      });
    return () => {
      cancelled = true;
    };
  }, [companyUuid]);

  // Eligibility mirrors the backend: credential actions require a local
  // credential (DTO localCredentialEnabled = hasLocalCredential, true for
  // local users AND mixed OIDC accounts), never just kind === 'local'.
  // Điều kiện khớp backend: hành động credentials cần localCredentialEnabled
  // (true cho cả local lẫn tài khoản OIDC trộn), không chỉ kind === 'local'.
  const canInvite = useCallback(
    (user: AdminAccountUserDto) => user.localCredentialEnabled && user.status === "invited",
    [],
  );
  // B1-R1: reset and forced rotation need an ACCEPTED password on the backend
  // (passwordHash), so hide both buttons for converted-but-unaccepted rows.
  // B1-R1: reset và ép đổi mật khẩu cần mật khẩu đã chấp nhận ở backend
  // (passwordHash), nên ẩn hai nút với hàng đã chuyển đổi chưa chấp nhận.
  const canReset = useCallback(
    (user: AdminAccountUserDto) => user.localCredentialEnabled && user.status === "active" && user.passwordSet,
    [],
  );
  const canForcePasswordChange = useCallback(
    (user: AdminAccountUserDto) => user.localCredentialEnabled && user.status === "active" && user.passwordSet,
    [],
  );
  // BLOCKER-3: an active OIDC account without a local credential can receive a
  // first Chorus-local credential when the company has local auth enabled. The
  // backend re-checks eligibility (real or pre-provisioned subject, never
  // synthetic local_/default_ subjects) and is authoritative on success.
  // BLOCKER-3: tài khoản OIDC active chưa có local credential có thể nhận
  // credential local đầu tiên khi công ty bật xác thực local. Backend kiểm tra
  // lại điều kiện (subject thật hoặc pre-provision, không nhận subject tổng hợp
  // local_/default_) và là nguồn quyết định cuối cùng.
  // B1-R1: a converted-but-unaccepted row (localCredentialEnabled but no
  // password yet) also keeps this action so the link can be re-issued when
  // lost or expired. / B1-R1: hàng đã chuyển đổi chưa chấp nhận vẫn giữ hành
  // động này để phát lại liên kết khi bị mất hoặc hết hạn.
  const canIssueFirstCredential = useCallback(
    (user: AdminAccountUserDto) =>
      user.kind === "oidc" &&
      user.status === "active" &&
      (!user.localCredentialEnabled || !user.passwordSet) &&
      authModeSnapshot?.localAuthEnabled === true,
    [authModeSnapshot],
  );

  /** Show a server error message for a specific row. / Hiển thị thông báo lỗi server cho một dòng cụ thể. */
  const showRowError = useCallback((uuid: string, err: unknown) => {
    setRowError({ uuid, message: err instanceof AdminApiError ? err.message : t("errors.network") });
  }, [t]);

  /** Create a new account; local invites return a credential link dialog. / Tạo tài khoản mới; lời mời local trả về hộp thoại liên kết credentials. */
  const handleCreate = useCallback(async () => {
    if (submitting.current) return;
    submitting.current = true;
    try {
      const body =
        createForm.authType === "local"
          ? {
              authType: "local" as const,
              username: createForm.username.trim(),
              email: createForm.email.trim(),
              ...(createForm.name.trim() ? { name: createForm.name.trim() } : {}),
              workspaceAdmin: createForm.workspaceAdmin,
            }
          : {
              authType: "oidc" as const,
              email: createForm.email.trim(),
              ...(createForm.name.trim() ? { name: createForm.name.trim() } : {}),
            };
      const result = await apiPost<AdminAccountMutationResult>(usersUrl, body);
      setCreateOpen(false);
      setCreateForm({ authType: "local", username: "", email: "", name: "", workspaceAdmin: false });
      if (result.credentialLink) {
        setCredentialLink(result.credentialLink);
        setCredentialLinkOpen(true);
      }
      void load(1);
    } catch (err) {
      setListError(err instanceof AdminApiError ? err.message : t("errors.network"));
    } finally {
      submitting.current = false;
    }
  }, [createForm, load, t, usersUrl]);

  /** Open the edit dialog pre-filled from a user row. / Mở hộp thoại sửa với dữ liệu điền sẵn từ dòng người dùng. */
  const openEdit = useCallback((user: AdminAccountUserDto) => {
    setEditing(user);
    setEditForm({ username: user.username, email: user.email, name: user.name, workspaceAdmin: user.workspaceAdmin });
    setRowError(null);
  }, []);

  /** Persist the edit dialog changes via PATCH. / Lưu thay đổi từ hộp thoại sửa qua PATCH. */
  const handleEdit = useCallback(async () => {
    if (!editing || submitting.current) return;
    submitting.current = true;
    try {
      const body: Record<string, unknown> = {
        name: editForm.name.trim(),
        workspaceAdmin: editForm.workspaceAdmin,
      };
      // Identifier edits follow the backend hasLocalCredential check:
      // local and mixed-credential accounts may edit username/email; pure
      // OIDC accounts are profile-only (server rejects identifier edits).
      // Sửa username/email theo hasLocalCredential của backend: tài khoản local
      // và trộn được sửa; OIDC thuần chỉ sửa hồ sơ (server từ chối).
      if (editing.localCredentialEnabled) {
        body.username = editForm.username.trim();
        body.email = editForm.email.trim();
      }
      await apiPatch<AdminAccountUserDto>(`${usersUrl}/${encodeURIComponent(editing.uuid)}`, body);
      setEditing(null);
      void load(page);
    } catch (err) {
      showRowError(editing.uuid, err);
    } finally {
      submitting.current = false;
    }
  }, [editForm, editing, load, page, showRowError, usersUrl]);

  /** Toggle a user between active and disabled. / Chuyển người dùng giữa active và disabled. */
  const toggleStatus = useCallback(
    async (user: AdminAccountUserDto) => {
      const nextStatus = user.status === "disabled" ? "active" : "disabled";
      setBusyUuid(user.uuid);
      setRowError(null);
      try {
        await apiPatch<AdminAccountUserDto>(`${usersUrl}/${encodeURIComponent(user.uuid)}`, { status: nextStatus });
        void load(page);
      } catch (err) {
        showRowError(user.uuid, err);
      } finally {
        setBusyUuid(null);
      }
    },
    [load, page, showRowError, usersUrl],
  );

  /**
   * Issue an invite, reset or first-credential link for a user.
   * Cấp liên kết credentials mời, đặt lại hoặc đầu tiên cho người dùng.
   * 'first-credential' is the BLOCKER-3 path that attaches the first Chorus-
   * local credential to an eligible active OIDC account.
   * 'first-credential' là đường dẫn BLOCKER-3 gắn credential local đầu tiên
   * cho tài khoản OIDC active đủ điều kiện.
   */
  const issueCredential = useCallback(
    async (user: AdminAccountUserDto, purpose: "invite" | "reset" | "first-credential") => {
      setBusyUuid(user.uuid);
      setRowError(null);
      try {
        const result = await apiPost<AdminAccountMutationResult>(
          `${usersUrl}/${encodeURIComponent(user.uuid)}/credentials`,
          { purpose },
        );
        if (result.credentialLink) {
          setCredentialLink(result.credentialLink);
          setCredentialLinkOpen(true);
        }
        void load(page);
      } catch (err) {
        showRowError(user.uuid, err);
      } finally {
        setBusyUuid(null);
      }
    },
    [load, page, showRowError, usersUrl],
  );

  /** Force the next login of a user to require a password change (409 surfaces the conflict). / Ép lần đăng nhập sau yêu cầu đổi mật khẩu (409 hiển thị xung đột). */
  const forcePasswordChange = useCallback(
    async (user: AdminAccountUserDto) => {
      setBusyUuid(user.uuid);
      setRowError(null);
      try {
        await apiPost<unknown>(`${usersUrl}/${encodeURIComponent(user.uuid)}/force-password-change`, {});
        void load(page);
      } catch (err) {
        showRowError(user.uuid, err);
      } finally {
        setBusyUuid(null);
      }
    },
    [load, page, showRowError, usersUrl],
  );

  /** Delete (soft-remove) the pending user after destructive confirmation. / Xóa (soft-remove) người dùng đang chờ sau xác nhận hủy hoại. */
  const confirmRemove = useCallback(async () => {
    if (!pendingRemove || submitting.current) return;
    submitting.current = true;
    try {
      await apiDelete<unknown>(`${usersUrl}/${encodeURIComponent(pendingRemove.user.uuid)}`);
      setPendingRemove(null);
      void load(page);
    } catch (err) {
      showRowError(pendingRemove.user.uuid, err);
      setPendingRemove(null);
    } finally {
      submitting.current = false;
    }
  }, [load, page, pendingRemove, showRowError, usersUrl]);

  // Identifier fields are editable whenever the account has a local
  // credential (mirrors backend hasLocalCredential), not only kind === 'local'.
  // Trường định danh editable khi tài khoản có local credential
  // (khớp hasLocalCredential của backend), không chỉ kind === 'local'.
  const editingHasLocalCredential = editing?.localCredentialEnabled === true;
  const statusBadgeClass = useMemo(
    () => ({
      active: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200",
      invited: "bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200",
      disabled: "bg-muted text-muted-foreground",
      deleted: "bg-destructive/10 text-destructive",
    }),
    [],
  );

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <CardTitle>{t("users.title")}</CardTitle>
        <Button type="button" onClick={() => setCreateOpen(true)}>
          {t("users.create")}
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label htmlFor="users-kind-filter">{t("users.filters.kind")}</Label>
            <Select value={kindFilter} onValueChange={setKindFilter}>
              <SelectTrigger id="users-kind-filter" className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("users.filters.allKinds")}</SelectItem>
                <SelectItem value="local">{t("users.filters.local")}</SelectItem>
                <SelectItem value="oidc">{t("users.filters.oidc")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="users-status-filter">{t("users.filters.status")}</Label>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger id="users-status-filter" className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("users.filters.allStatuses")}</SelectItem>
                <SelectItem value="invited">{t("users.filters.invited")}</SelectItem>
                <SelectItem value="active">{t("users.filters.active")}</SelectItem>
                <SelectItem value="disabled">{t("users.filters.disabled")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {listError && <p role="alert" className="text-sm text-destructive">{listError}</p>}

        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("users.columns.name")}</TableHead>
                <TableHead>{t("users.columns.username")}</TableHead>
                <TableHead>{t("users.columns.email")}</TableHead>
                <TableHead>{t("users.columns.kind")}</TableHead>
                <TableHead>{t("users.columns.status")}</TableHead>
                <TableHead>{t("users.columns.workspaceAdmin")}</TableHead>
                <TableHead>{t("users.columns.createdAt")}</TableHead>
                <TableHead className="text-right">{t("users.columns.actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading && users.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="text-center text-muted-foreground">
                    {t("common.loading")}
                  </TableCell>
                </TableRow>
              ) : users.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="text-center text-muted-foreground">
                    {t("users.empty")}
                  </TableCell>
                </TableRow>
              ) : (
                users.map((user) => (
                  <TableRow key={user.uuid}>
                    <TableCell className="font-medium">{user.name || t("users.noName")}</TableCell>
                    <TableCell>{user.username || "—"}</TableCell>
                    <TableCell>{user.email || "—"}</TableCell>
                    <TableCell>
                      <Badge variant="outline">{user.kind === "local" ? t("users.filters.local") : t("users.filters.oidc")}</Badge>
                    </TableCell>
                    <TableCell>
                      <Badge className={statusBadgeClass[user.status] ?? ""}>{t(`users.statuses.${user.status}`)}</Badge>
                      {user.passwordChangeRequired && (
                        <span className="ml-1 text-xs text-muted-foreground">{t("users.passwordChangeRequired")}</span>
                      )}
                    </TableCell>
                    <TableCell>{user.workspaceAdmin ? t("common.yes") : t("common.no")}</TableCell>
                    <TableCell>{new Date(user.createdAt).toLocaleString()}</TableCell>
                    <TableCell className="space-x-1 text-right">
                      {rowError?.uuid === user.uuid && (
                        <p role="alert" className="mb-1 text-xs text-destructive">{rowError.message}</p>
                      )}
                      <Button type="button" variant="outline" size="sm" disabled={busyUuid === user.uuid} onClick={() => openEdit(user)}>
                        {t("users.actions.edit")}
                      </Button>
                      {canInvite(user) && (
                        <Button type="button" variant="outline" size="sm" disabled={busyUuid === user.uuid} onClick={() => void issueCredential(user, "invite")}>
                          {t("users.actions.invite")}
                        </Button>
                      )}
                      {canReset(user) && (
                        <Button type="button" variant="outline" size="sm" disabled={busyUuid === user.uuid} onClick={() => void issueCredential(user, "reset")}>
                          {t("users.actions.resetPassword")}
                        </Button>
                      )}
                      {canIssueFirstCredential(user) && (
                        <Button type="button" variant="outline" size="sm" disabled={busyUuid === user.uuid} onClick={() => void issueCredential(user, "first-credential")}>
                          {/* B1-R1: converted-but-unaccepted rows get a re-issue label. / B1-R1: hàng đã chuyển đổi chưa chấp nhận dùng nhãn phát lại. */}
                          {user.localCredentialEnabled
                            ? t("users.actions.reissueFirstCredential")
                            : t("users.actions.issueFirstCredential")}
                        </Button>
                      )}
                      {canForcePasswordChange(user) && (
                        <Button type="button" variant="outline" size="sm" disabled={busyUuid === user.uuid} onClick={() => void forcePasswordChange(user)}>
                          {t("users.actions.forcePasswordChange")}
                        </Button>
                      )}
                      {(user.status === "active" || user.status === "disabled") && (
                        <Button type="button" variant="outline" size="sm" disabled={busyUuid === user.uuid} onClick={() => void toggleStatus(user)}>
                          {user.status === "disabled" ? t("users.actions.enable") : t("users.actions.disable")}
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="text-destructive"
                        disabled={busyUuid === user.uuid}
                        onClick={() => setPendingRemove({ user })}
                      >
                        {t("users.actions.remove")}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>

        <PaginationControls
          meta={meta}
          disabled={loading}
          onPrev={() => void load(Math.max(1, page - 1))}
          onNext={() => void load(page + 1)}
        />

        {/* Create dialog */}
        <Dialog open={createOpen} onOpenChange={setCreateOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("users.createDialogTitle")}</DialogTitle>
              <DialogDescription>{t("users.createDialogDescription")}</DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <div className="space-y-1">
                <Label htmlFor="create-auth-type">{t("users.authTypeLabel")}</Label>
                <Select
                  value={createForm.authType}
                  onValueChange={(value) => setCreateForm((prev) => ({ ...prev, authType: value === "oidc" ? "oidc" : "local" }))}
                >
                  <SelectTrigger id="create-auth-type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="local">{t("users.filters.local")}</SelectItem>
                    <SelectItem value="oidc">{t("users.filters.oidc")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {createForm.authType === "local" ? (
                <div className="space-y-1">
                  <Label htmlFor="create-username">{t("users.usernameLabel")}</Label>
                  <Input
                    id="create-username"
                    value={createForm.username}
                    onChange={(event) => setCreateForm((prev) => ({ ...prev, username: event.target.value }))}
                  />
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">{t("users.oidcPreprovisionHint")}</p>
              )}
              <div className="space-y-1">
                <Label htmlFor="create-email">{t("users.emailLabel")}</Label>
                <Input
                  id="create-email"
                  type="email"
                  value={createForm.email}
                  onChange={(event) => setCreateForm((prev) => ({ ...prev, email: event.target.value }))}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="create-name">{t("users.nameLabel")}</Label>
                <Input
                  id="create-name"
                  value={createForm.name}
                  onChange={(event) => setCreateForm((prev) => ({ ...prev, name: event.target.value }))}
                />
              </div>
              {createForm.authType === "local" && (
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="create-workspace-admin"
                    checked={createForm.workspaceAdmin}
                    onCheckedChange={(checked) => setCreateForm((prev) => ({ ...prev, workspaceAdmin: checked === true }))}
                  />
                  <Label htmlFor="create-workspace-admin">{t("users.workspaceAdminLabel")}</Label>
                </div>
              )}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
                {t("common.cancel")}
              </Button>
              <Button type="button" onClick={() => void handleCreate()}>
                {t("common.create")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Edit dialog */}
        <Dialog open={editing !== null} onOpenChange={(next) => { if (!next) setEditing(null); }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("users.editDialogTitle", { name: editing?.name || editing?.username || editing?.email || "" })}</DialogTitle>
              <DialogDescription>{t("users.editDialogDescription")}</DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              {editingHasLocalCredential ? (
                <>
                  <div className="space-y-1">
                    <Label htmlFor="edit-username">{t("users.usernameLabel")}</Label>
                    <Input
                      id="edit-username"
                      value={editForm.username}
                      onChange={(event) => setEditForm((prev) => ({ ...prev, username: event.target.value }))}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="edit-email">{t("users.emailLabel")}</Label>
                    <Input
                      id="edit-email"
                      type="email"
                      value={editForm.email}
                      onChange={(event) => setEditForm((prev) => ({ ...prev, email: event.target.value }))}
                      data-testid="edit-email-input"
                    />
                  </div>
                </>
              ) : (
                <p className="text-sm text-muted-foreground">{t("users.oidcProfileOnlyHint")}</p>
              )}
              <div className="space-y-1">
                <Label htmlFor="edit-name">{t("users.nameLabel")}</Label>
                <Input
                  id="edit-name"
                  value={editForm.name}
                  onChange={(event) => setEditForm((prev) => ({ ...prev, name: event.target.value }))}
                />
              </div>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="edit-workspace-admin"
                  checked={editForm.workspaceAdmin}
                  onCheckedChange={(checked) => setEditForm((prev) => ({ ...prev, workspaceAdmin: checked === true }))}
                />
                <Label htmlFor="edit-workspace-admin">{t("users.workspaceAdminLabel")}</Label>
              </div>
              {rowError && editing && rowError.uuid === editing.uuid && (
                <p role="alert" className="text-sm text-destructive">{rowError.message}</p>
              )}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditing(null)}>
                {t("common.cancel")}
              </Button>
              <Button type="button" onClick={() => void handleEdit()}>
                {t("common.save")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Remove confirmation (names the target account) */}
        <ConfirmDialog
          open={pendingRemove !== null}
          onOpenChange={(next) => { if (!next) setPendingRemove(null); }}
          title={t("users.removeTitle")}
          description={t("users.removeDescription", {
            name: pendingRemove?.user.name || pendingRemove?.user.username || pendingRemove?.user.email || "",
          })}
          confirmLabel={t("users.actions.remove")}
          onConfirm={() => void confirmRemove()}
        />

        {/* Credential link dialog */}
        <CredentialLinkDialog open={credentialLinkOpen} onOpenChange={setCredentialLinkOpen} link={credentialLink} />
      </CardContent>
    </Card>
  );
}