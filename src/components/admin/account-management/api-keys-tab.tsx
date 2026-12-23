"use client";

/**
 * API-keys tab of the Superadmin account-management panel.
 * Tab API-key của bảng quản lý tài khoản Superadmin.
 * Lists company API keys (never any secret material), issues new keys with a
 * one-time raw-key reveal dialog (copy with visible success/failure feedback),
 * edits non-secret metadata (name / expiry) and revokes keys behind a
 * destructive confirmation that names the key and its agent.
 * Liệt kê API-key của công ty (không lộ dữ liệu bí mật), cấp khóa mới với hộp
 * thoại hiển thị khóa gốc dùng một lần (copy kèm phản hồi thành công/thất bại
 * rõ ràng), sửa metadata không bí mật (tên / thời hạn) và thu hồi sau xác nhận
 * hủy hoại nêu rõ khóa và Agent sở hữu.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { accountsBase, AdminApiError, apiDelete, apiGetPage, apiPatch, apiPost } from "./api";
import type { AdminAgentDto, AdminApiKeyDto, IssuedAdminApiKeyDto, PageMeta } from "./types";
import { ConfirmDialog } from "./confirm-dialog";
import { PaginationControls } from "./pagination-controls";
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const PAGE_SIZE = 20;
const AGENT_PAGE_SIZE = 100;

/** Props for ApiKeysTab. / Thuộc tính của ApiKeysTab. */
export interface ApiKeysTabProps {
  /** Company UUID from the route. / UUID công ty từ route. */
  companyUuid: string;
}

/**
 * Convert a datetime-local input value into an ISO string or empty string.
 * Chuyển giá trị input datetime-local thành chuỗi ISO hoặc chuỗi rỗng.
 * @param value - datetime-local input value (yyyy-MM-ddTHH:mm). / Giá trị input datetime-local.
 * @returns ISO 8601 string when valid, empty string otherwise (server maps '' → null).
 *          Chuỗi ISO 8601 khi hợp lệ, chuỗi rỗng nếu không (server ánh xạ '' → null).
 */
function toIsoOrEmpty(value: string): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

/**
 * Convert an ISO timestamp into a datetime-local input value.
 * Chuyển timestamp ISO thành giá trị input datetime-local.
 * @param iso - ISO timestamp or null. / Timestamp ISO hoặc null.
 * @returns datetime-local value string, empty when input is null/invalid.
 *          Chuỗi giá trị datetime-local, rỗng khi input null/không hợp lệ.
 */
function toDatetimeLocal(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * One-time raw-key reveal dialog with copy feedback.
 * Hộp thoại hiển thị khóa gốc dùng một lần kèm phản hồi copy.
 * The raw key is displayed exactly once here; closing the dialog discards it.
 * Khóa gốc chỉ được hiển thị đúng một lần tại đây; đóng hộp thoại sẽ hủy bỏ.
 */
interface KeyRevealDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  issued: IssuedAdminApiKeyDto | null;
}

/**
 * Render the one-time key reveal dialog.
 * Hiển thị hộp thoại hiển thị khóa dùng một lần.
 */
function KeyRevealDialog({ open, onOpenChange, issued }: KeyRevealDialogProps) {
  const t = useTranslations("admin.accountManagement");
  const [copyStatus, setCopyStatus] = useState<"" | "copied" | "copyFailed">("");
  const generation = useRef(0);

  /**
   * Copy the raw key to the clipboard and record visible feedback.
   * Copy khóa gốc vào clipboard và ghi nhận phản hồi rõ ràng.
   */
  const handleCopy = useCallback(async () => {
    if (!issued) return;
    const gen = ++generation.current;
    try {
      await navigator.clipboard.writeText(issued.key);
      if (gen === generation.current) setCopyStatus("copied");
    } catch {
      if (gen === generation.current) setCopyStatus("copyFailed");
    }
  }, [issued]);

  /** Reset copy feedback whenever the dialog opens with a new key. / Đặt lại phản hồi copy khi hộp thoại mở với khóa mới. */
  useEffect(() => {
    if (open) setCopyStatus("");
  }, [open, issued]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-lg"
        onEscapeKeyDown={(event) => event.preventDefault()}
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{t("apiKeys.revealTitle")}</DialogTitle>
          <DialogDescription>{t("apiKeys.revealDescription")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="issued-key">{t("apiKeys.revealKeyLabel")}</Label>
            <Input
              id="issued-key"
              readOnly
              value={issued?.key ?? ""}
              onFocus={(event) => event.currentTarget.select()}
              data-testid="issued-key-input"
            />
          </div>
          <Button type="button" onClick={handleCopy} data-testid="copy-key-button">
            {t("apiKeys.copyKey")}
          </Button>
          {copyStatus === "copied" && (
            <div role="status" className="text-sm text-emerald-600 dark:text-emerald-400">
              {t("apiKeys.copySuccess")}
            </div>
          )}
          {copyStatus === "copyFailed" && (
            <div role="alert" className="text-sm text-destructive">
              {t("apiKeys.copyFailed")}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button type="button" onClick={() => onOpenChange(false)}>
            {t("apiKeys.revealClose")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Render the API-keys list and lifecycle actions.
 * Hiển thị danh sách API-key và các hành động vòng đời.
 */
export function ApiKeysTab({ companyUuid }: ApiKeysTabProps) {
  const t = useTranslations("admin.accountManagement");
  const apiKeysUrl = `${accountsBase(companyUuid)}/api-keys`;
  const agentsUrl = `${accountsBase(companyUuid)}/agents`;

  const [keys, setKeys] = useState<AdminApiKeyDto[]>([]);
  const [meta, setMeta] = useState<PageMeta>({ page: 1, pageSize: PAGE_SIZE, total: 0 });
  const [page, setPage] = useState(1);
  const [agentFilter, setAgentFilter] = useState<string>("all");
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [agents, setAgents] = useState<AdminAgentDto[]>([]);

  const [issueOpen, setIssueOpen] = useState(false);
  const [issueAgentUuid, setIssueAgentUuid] = useState<string>("");
  const [issueName, setIssueName] = useState<string>("");
  const [issueExpiresAt, setIssueExpiresAt] = useState<string>("");
  const [issueError, setIssueError] = useState<string | null>(null);

  const [issued, setIssued] = useState<IssuedAdminApiKeyDto | null>(null);
  const [revealOpen, setRevealOpen] = useState(false);

  const [editing, setEditing] = useState<AdminApiKeyDto | null>(null);
  const [editName, setEditName] = useState<string>("");
  const [editExpiresAt, setEditExpiresAt] = useState<string>("");
  const [editError, setEditError] = useState<string | null>(null);

  const [pendingRevoke, setPendingRevoke] = useState<AdminApiKeyDto | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const submitting = useRef(false);

  /** Fetch one page of API keys with the current agent filter. / Tải một trang API-key với bộ lọc Agent hiện tại. */
  const load = useCallback(
    async (targetPage: number) => {
      setLoading(true);
      setListError(null);
      try {
        const params = new URLSearchParams({ page: String(targetPage), pageSize: String(PAGE_SIZE) });
        if (agentFilter !== "all") params.set("agentUuid", agentFilter);
        const result = await apiGetPage<AdminApiKeyDto>(`${apiKeysUrl}?${params.toString()}`);
        setKeys(result.items);
        setMeta(result.meta);
        setPage(targetPage);
      } catch (err) {
        setListError(err instanceof AdminApiError ? err.message : t("errors.network"));
      } finally {
        setLoading(false);
      }
    },
    [apiKeysUrl, agentFilter, t],
  );

  /** Fetch agents available for the issue/filter selects. / Tải danh sách Agent cho bộ chọn cấp khóa/lọc. */
  const loadAgents = useCallback(async () => {
    try {
      const result = await apiGetPage<AdminAgentDto>(`${agentsUrl}?page=1&pageSize=${AGENT_PAGE_SIZE}`);
      setAgents(result.items);
    } catch {
      setAgents([]);
    }
  }, [agentsUrl]);

  useEffect(() => {
    void load(1);
  }, [load]);

  useEffect(() => {
    void loadAgents();
  }, [loadAgents]);

  /** Open the issue dialog with a fresh form. / Mở hộp thoại cấp khóa với form mới. */
  const openIssue = useCallback(() => {
    setIssueAgentUuid(agents[0]?.uuid ?? "");
    setIssueName("");
    setIssueExpiresAt("");
    setIssueError(null);
    setIssueOpen(true);
  }, [agents]);

  /**
   * Open the edit dialog pre-filled with the key metadata.
   * Mở hộp thoại sửa với metadata khóa điền sẵn.
   * Unnamed keys carry a null name; the input starts empty instead of
   * throwing on a null trim.
   * Khóa không tên có name null; input bắt đầu rỗng thay vì lỗi khi trim null.
   */
  const openEdit = useCallback((key: AdminApiKeyDto) => {
    setEditing(key);
    setEditName(key.name ?? "");
    setEditExpiresAt(toDatetimeLocal(key.expiresAt));
    setEditError(null);
  }, []);

  /** Submit the issue form; on success open the one-time reveal dialog. / Gửi form cấp khóa; thành công mở hộp thoại hiển thị một lần. */
  const handleIssue = useCallback(async () => {
    if (submitting.current || !issueAgentUuid) return;
    submitting.current = true;
    setIssueError(null);
    try {
      const result = await apiPost<IssuedAdminApiKeyDto>(apiKeysUrl, {
        agentUuid: issueAgentUuid,
        name: issueName.trim() || undefined,
        expiresAt: toIsoOrEmpty(issueExpiresAt) || null,
      });
      setIssueOpen(false);
      setIssued(result);
      setRevealOpen(true);
      void load(1);
    } catch (err) {
      setIssueError(err instanceof AdminApiError ? err.message : t("errors.network"));
    } finally {
      submitting.current = false;
    }
  }, [apiKeysUrl, issueAgentUuid, issueName, issueExpiresAt, load, t]);

  /** Submit the edit form; PATCHes name + expiry. / Gửi form sửa; PATCH tên + thời hạn. */
  const handleEdit = useCallback(async () => {
    if (submitting.current || !editing) return;
    submitting.current = true;
    setEditError(null);
    try {
      const updated = await apiPatch<AdminApiKeyDto>(`${apiKeysUrl}/${encodeURIComponent(editing.uuid)}`, {
        name: editName.trim(),
        expiresAt: toIsoOrEmpty(editExpiresAt) || null,
      });
      setKeys((prev) => prev.map((k) => (k.uuid === updated.uuid ? updated : k)));
      setEditing(null);
    } catch (err) {
      setEditError(err instanceof AdminApiError ? err.message : t("errors.network"));
    } finally {
      submitting.current = false;
    }
  }, [apiKeysUrl, editing, editName, editExpiresAt, t]);

  /**
   * Revoke the pending key after confirmation.
   * Thu hồi khóa đang chờ sau khi xác nhận.
   * On failure the confirmation stays open and shows the server error, so a
   * failed revoke can never be mistaken for success; retry or cancel is left
   * to the admin.
   * Khi thất bại, hộp thoại xác nhận giữ nguyên và hiện lỗi server, tránh nhầm
   * thất bại là thành công; admin chọn thử lại hoặc hủy.
   */
  const handleRevoke = useCallback(async () => {
    if (submitting.current || !pendingRevoke) return;
    submitting.current = true;
    setRevokeError(null);
    try {
      await apiDelete(`${apiKeysUrl}/${encodeURIComponent(pendingRevoke.uuid)}`);
      setPendingRevoke(null);
      void load(page);
    } catch (err) {
      setRevokeError(err instanceof AdminApiError ? err.message : t("errors.network"));
    } finally {
      submitting.current = false;
    }
  }, [apiKeysUrl, pendingRevoke, load, page, t]);

  /**
   * Format an ISO timestamp or render an em dash placeholder.
   * Định dạng timestamp ISO hoặc hiển thị ký tự gạch dài placeholder.
   */
  const formatDateTime = useCallback(
    (iso: string | null): string => {
      if (!iso) return "—";
      const date = new Date(iso);
      return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
    },
    [],
  );

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle>{t("apiKeys.title")}</CardTitle>
        <Button type="button" onClick={openIssue} disabled={agents.length === 0} data-testid="issue-key-button">
          {t("apiKeys.create")}
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Label htmlFor="key-agent-filter" className="shrink-0">
            {t("apiKeys.filters.agent")}
          </Label>
          <Select
            value={agentFilter}
            onValueChange={(value) => {
              setAgentFilter(value);
              void load(1);
            }}
          >
            <SelectTrigger id="key-agent-filter" className="w-64">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("apiKeys.filters.allAgents")}</SelectItem>
              {agents.map((agent) => (
                <SelectItem key={agent.uuid} value={agent.uuid}>
                  {agent.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {loading && (
          <div className="text-sm text-muted-foreground">{t("common.loading")}</div>
        )}

        {!loading && listError && (
          <div role="alert" className="text-sm text-destructive">
            {listError}
          </div>
        )}

        {!loading && !listError && keys.length === 0 && (
          <div className="text-sm text-muted-foreground">{t("apiKeys.empty")}</div>
        )}

        {!loading && !listError && keys.length > 0 && (
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("apiKeys.columns.prefix")}</TableHead>
                  <TableHead>{t("apiKeys.columns.name")}</TableHead>
                  <TableHead>{t("apiKeys.columns.agent")}</TableHead>
                  <TableHead>{t("apiKeys.columns.lastUsed")}</TableHead>
                  <TableHead>{t("apiKeys.columns.expiresAt")}</TableHead>
                  <TableHead>{t("apiKeys.columns.createdAt")}</TableHead>
                  <TableHead>{t("users.columns.actions")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {keys.map((key) => (
                  <TableRow key={key.uuid}>
                    <TableCell className="font-mono">{key.prefix}…</TableCell>
                    <TableCell>{key.name || "—"}</TableCell>
                    <TableCell>{key.agent.name}</TableCell>
                    <TableCell>{formatDateTime(key.lastUsed)}</TableCell>
                    <TableCell>{formatDateTime(key.expiresAt)}</TableCell>
                    <TableCell>{formatDateTime(key.createdAt)}</TableCell>
                    <TableCell className="space-x-2">
                      <Button type="button" variant="outline" size="sm" onClick={() => openEdit(key)} data-testid={`edit-key-${key.uuid}`}>
                        {t("apiKeys.actions.edit")}
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        onClick={() => { setRevokeError(null); setPendingRevoke(key); }}
                        data-testid={`revoke-key-${key.uuid}`}
                      >
                        {t("apiKeys.actions.revoke")}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}

        <PaginationControls
          meta={meta}
          disabled={loading}
          onPrev={() => void load(page - 1)}
          onNext={() => void load(page + 1)}
        />
      </CardContent>

      {/* Issue dialog / Hộp thoại cấp khóa */}
      <Dialog open={issueOpen} onOpenChange={setIssueOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("apiKeys.createDialogTitle")}</DialogTitle>
            <DialogDescription>{t("apiKeys.createDialogDescription")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="issue-agent">{t("apiKeys.agentLabel")}</Label>
              <Select value={issueAgentUuid} onValueChange={setIssueAgentUuid}>
                <SelectTrigger id="issue-agent">
                  <SelectValue placeholder={t("apiKeys.agentLabel")} />
                </SelectTrigger>
                <SelectContent>
                  {agents.map((agent) => (
                    <SelectItem key={agent.uuid} value={agent.uuid}>
                      {agent.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="issue-name">{t("apiKeys.nameLabel")}</Label>
              <Input
                id="issue-name"
                value={issueName}
                onChange={(event) => setIssueName(event.target.value)}
                data-testid="issue-name-input"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="issue-expires">{t("apiKeys.expiresAtLabel")}</Label>
              <Input
                id="issue-expires"
                type="datetime-local"
                value={issueExpiresAt}
                onChange={(event) => setIssueExpiresAt(event.target.value)}
                data-testid="issue-expires-input"
              />
              <p className="text-xs text-muted-foreground">{t("apiKeys.expiresHint")}</p>
            </div>
            {issueError && (
              <div role="alert" className="text-sm text-destructive">
                {issueError}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setIssueOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="button" onClick={() => void handleIssue()} disabled={!issueAgentUuid} data-testid="issue-submit">
              {t("apiKeys.create")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* One-time reveal dialog / Hộp thoại hiển thị khóa dùng một lần */}
      <KeyRevealDialog open={revealOpen} onOpenChange={setRevealOpen} issued={issued} />

      {/* Edit metadata dialog / Hộp thoại sửa metadata */}
      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("apiKeys.editDialogTitle", { name: editing?.name ?? "" })}</DialogTitle>
            <DialogDescription>{t("apiKeys.editDialogDescription")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="edit-name">{t("apiKeys.nameLabel")}</Label>
              <Input
                id="edit-name"
                value={editName}
                onChange={(event) => setEditName(event.target.value)}
                data-testid="edit-name-input"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="edit-expires">{t("apiKeys.expiresAtLabel")}</Label>
              <Input
                id="edit-expires"
                type="datetime-local"
                value={editExpiresAt}
                onChange={(event) => setEditExpiresAt(event.target.value)}
                data-testid="edit-expires-input"
              />
            </div>
            {editError && (
              <div role="alert" className="text-sm text-destructive">
                {editError}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setEditing(null)}>
              {t("common.cancel")}
            </Button>
            <Button type="button" onClick={() => void handleEdit()} data-testid="edit-submit">
              {t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Revoke confirmation / Xác nhận thu hồi */}
      <ConfirmDialog
        open={pendingRevoke !== null}
        onOpenChange={(open) => !open && setPendingRevoke(null)}
        title={t("apiKeys.revokeTitle")}
        description={t("apiKeys.revokeDescription", {
          name: pendingRevoke?.name ?? "",
          agentName: pendingRevoke?.agent.name ?? "",
        })}
        confirmLabel={t("apiKeys.actions.revoke")}
        destructive
        error={revokeError}
        onConfirm={() => void handleRevoke()}
      />
    </Card>
  );
}