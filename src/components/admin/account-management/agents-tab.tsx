"use client";

/**
 * Agents tab of the Superadmin account-management panel.
 * Tab Agent của bảng quản lý tài khoản Superadmin.
 * Lists company agents, creates/edits them (owner picker limited to ALL
 * active users of the company, permission presets via AgentPermissionPicker,
 * persona and system prompt textareas) and deletes them behind a destructive
 * confirmation that names the target agent.
 * Liệt kê Agent của công ty, tạo/sửa (chọn chủ sở hữu là MỌI người dùng đang
 * hoạt động của công ty, preset quyền qua AgentPermissionPicker, textarea
 * persona và system prompt) và xóa sau xác nhận hủy hoại nêu rõ Agent đích.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ROLE_PRESETS, type PresetKey } from "@/lib/authz/presets";
import { AgentPermissionPicker, type AgentPermissionPickerChange } from "@/components/AgentPermissionPicker";
import { accountsBase, AdminApiError, apiDelete, apiGet, apiGetPage, apiPatch, apiPost } from "./api";
import type { AdminAccountUserDto, AdminAgentDetailDto, AdminAgentDto, PageMeta } from "./types";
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
import { Textarea } from "@/components/ui/textarea";

const PAGE_SIZE = 20;
const OWNER_PAGE_SIZE = 100;

/** Props for AgentsTab. / Thuộc tính của AgentsTab. */
export interface AgentsTabProps {
  /** Company UUID from the route. / UUID công ty từ route. */
  companyUuid: string;
}

/** Form state of the agent create/edit dialog. / Trạng thái form của hộp thoại tạo/sửa Agent. */
interface AgentFormState {
  name: string;
  ownerUuid: string;
  preset: PresetKey | "custom";
  roles: string[];
  permissions: string[];
  persona: string;
  systemPrompt: string;
}

/**
 * Derive the picker preset from a roles array.
 * Suy ra preset cho bộ chọn từ mảng roles.
 * @param roles - Agent roles from the DTO. / Roles của Agent từ DTO.
 * @returns The preset key when roles match exactly one preset, else "custom".
 *          Khóa preset khi roles khớp đúng một preset, ngược lại là "custom".
 */
function derivePreset(roles: string[]): PresetKey | "custom" {
  if (roles.length === 1 && roles[0] in ROLE_PRESETS) return roles[0] as PresetKey;
  return "custom";
}

/**
 * Render the agents list and lifecycle actions.
 * Hiển thị danh sách Agent và các hành động vòng đời.
 */
export function AgentsTab({ companyUuid }: AgentsTabProps) {
  const t = useTranslations("admin.accountManagement");
  const agentsUrl = `${accountsBase(companyUuid)}/agents`;

  const [agents, setAgents] = useState<AdminAgentDto[]>([]);
  const [meta, setMeta] = useState<PageMeta>({ page: 1, pageSize: PAGE_SIZE, total: 0 });
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [owners, setOwners] = useState<AdminAccountUserDto[]>([]);
  const [ownersLoading, setOwnersLoading] = useState(true);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingUuid, setEditingUuid] = useState<string | null>(null);
  const [form, setForm] = useState<AgentFormState>({
    name: "",
    ownerUuid: "",
    preset: "developer_agent",
    roles: ["developer_agent"],
    permissions: [],
    persona: "",
    systemPrompt: "",
  });
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<AdminAgentDto | null>(null);
  const submitting = useRef(false);

  /** Fetch one page of agents. / Tải một trang Agent. */
  const load = useCallback(
    async (targetPage: number) => {
      setLoading(true);
      setListError(null);
      try {
        const result = await apiGetPage<AdminAgentDto>(
          `${agentsUrl}?page=${targetPage}&pageSize=${PAGE_SIZE}`,
        );
        setAgents(result.items);
        setMeta(result.meta);
        setPage(targetPage);
      } catch (err) {
        setListError(err instanceof AdminApiError ? err.message : t("errors.network"));
      } finally {
        setLoading(false);
      }
    },
    [agentsUrl, t],
  );

  /**
   * Fetch all active users eligible as agent owners.
   * Tải toàn bộ người dùng đang hoạt động đủ điều kiện làm chủ sở hữu Agent.
   * The backend requireActiveOwner accepts ANY active undeleted user of the
   * company (no kind/authType filter), so OIDC users must appear too.
   * Backend requireActiveOwner chấp nhận MỌI user active của công ty
   * (không lọc kind/authType), nên cả user OIDC phải xuất hiện.
   */
  const loadOwners = useCallback(async () => {
    setOwnersLoading(true);
    try {
      const result = await apiGetPage<AdminAccountUserDto>(
        `${accountsBase(companyUuid)}/users?status=active&pageSize=${OWNER_PAGE_SIZE}`,
      );
      setOwners(result.items);
    } catch {
      setOwners([]);
    } finally {
      setOwnersLoading(false);
    }
  }, [companyUuid]);

  useEffect(() => {
    void load(1);
    void loadOwners();
  }, [load, loadOwners]);

  /** Open the dialog pre-filled for creating a new agent. / Mở hộp thoại điền sẵn để tạo Agent mới. */
  const openCreate = useCallback(() => {
    setEditingUuid(null);
    setForm({
      name: "",
      ownerUuid: owners[0]?.uuid ?? "",
      preset: "developer_agent",
      roles: ["developer_agent"],
      permissions: [],
      persona: "",
      systemPrompt: "",
    });
    setDialogError(null);
    setDialogOpen(true);
  }, [owners]);

  /** Open the dialog pre-filled from an agent detail (fetches systemPrompt). / Mở hộp thoại điền từ chi tiết Agent (tải systemPrompt). */
  const openEdit = useCallback(async (agent: AdminAgentDto) => {
    setEditingUuid(agent.uuid);
    setForm({
      name: agent.name,
      ownerUuid: agent.ownerUuid ?? "",
      preset: derivePreset(agent.roles),
      roles: agent.roles,
      permissions: agent.permissions,
      persona: agent.persona ?? "",
      systemPrompt: "",
    });
    setDialogError(null);
    setDialogOpen(true);
    try {
      // The list DTO omits systemPrompt; fetch the detail to fill it.
      // DTO danh sách không có systemPrompt; tải chi tiết để điền vào.
      const detail = await apiGet<AdminAgentDetailDto>(`${agentsUrl}/${encodeURIComponent(agent.uuid)}`);
      setForm((prev) => (prev.systemPrompt === "" ? { ...prev, systemPrompt: detail.systemPrompt ?? "" } : prev));
    } catch {
      setDialogError(t("errors.network"));
    }
  }, [agentsUrl, t]);

  /** Apply a permission-picker change to the form state. / Áp dụng thay đổi của bộ chọn quyền vào trạng thái form. */
  const handlePickerChange = useCallback((next: AgentPermissionPickerChange) => {
    setForm((prev) => ({ ...prev, preset: next.preset, roles: next.roles, permissions: next.permissions }));
  }, []);

  /** Create or update the agent depending on dialog mode. / Tạo hoặc cập nhật Agent tùy chế độ hộp thoại. */
  const handleSubmit = useCallback(async () => {
    if (submitting.current) return;
    submitting.current = true;
    setDialogError(null);
    try {
      const body: Record<string, unknown> = {
        name: form.name.trim(),
        persona: form.persona.trim() || null,
        roles: form.roles,
        permissions: form.permissions,
      };
      if (form.ownerUuid) body.ownerUuid = form.ownerUuid;
      // systemPrompt is persisted on create AND update (backend
      // createAdminAgent/updateAdminAgent both accept it).
      // systemPrompt được lưu khi tạo lẫn cập nhật (backend chấp nhận cả hai).
      body.systemPrompt = form.systemPrompt.trim() || null;
      if (editingUuid) {
        await apiPatch<AdminAgentDto>(`${agentsUrl}/${encodeURIComponent(editingUuid)}`, body);
      } else {
        await apiPost<AdminAgentDto>(agentsUrl, body);
      }
      setDialogOpen(false);
      void load(page);
    } catch (err) {
      setDialogError(err instanceof AdminApiError ? err.message : t("errors.network"));
    } finally {
      submitting.current = false;
    }
  }, [agentsUrl, editingUuid, form, load, page, t]);

  /** Delete the pending agent after destructive confirmation. / Xóa Agent đang chờ sau xác nhận hủy hoại. */
  const confirmDelete = useCallback(async () => {
    if (!pendingDelete || submitting.current) return;
    submitting.current = true;
    try {
      await apiDelete<unknown>(`${agentsUrl}/${encodeURIComponent(pendingDelete.uuid)}`);
      setPendingDelete(null);
      void load(page);
    } catch (err) {
      setListError(err instanceof AdminApiError ? err.message : t("errors.network"));
      setPendingDelete(null);
    } finally {
      submitting.current = false;
    }
  }, [agentsUrl, load, page, pendingDelete, t]);

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <CardTitle>{t("agents.title")}</CardTitle>
        <Button type="button" onClick={openCreate}>
          {t("agents.create")}
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {listError && <p role="alert" className="text-sm text-destructive">{listError}</p>}
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("agents.columns.name")}</TableHead>
                <TableHead>{t("agents.columns.roles")}</TableHead>
                <TableHead>{t("agents.columns.owner")}</TableHead>
                <TableHead>{t("agents.columns.lastActive")}</TableHead>
                <TableHead>{t("agents.columns.createdAt")}</TableHead>
                <TableHead className="text-right">{t("agents.columns.actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading && agents.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-muted-foreground">
                    {t("common.loading")}
                  </TableCell>
                </TableRow>
              ) : agents.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-muted-foreground">
                    {t("agents.empty")}
                  </TableCell>
                </TableRow>
              ) : (
                agents.map((agent) => {
                  const owner = owners.find((user) => user.uuid === agent.ownerUuid);
                  return (
                    <TableRow key={agent.uuid}>
                      <TableCell className="font-medium">{agent.name}</TableCell>
                      <TableCell>{agent.roles.join(", ")}</TableCell>
                      <TableCell>{owner?.name || owner?.username || agent.ownerUuid || "—"}</TableCell>
                      <TableCell>{agent.lastActiveAt ? new Date(agent.lastActiveAt).toLocaleString() : "—"}</TableCell>
                      <TableCell>{new Date(agent.createdAt).toLocaleString()}</TableCell>
                      <TableCell className="space-x-1 text-right">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            void openEdit(agent);
                          }}
                        >
                          {t("agents.actions.edit")}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="text-destructive"
                          onClick={() => setPendingDelete(agent)}
                        >
                          {t("agents.actions.delete")}
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })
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

        {/* Create/edit dialog */}
        <Dialog open={dialogOpen} onOpenChange={(next) => { if (!next) setDialogOpen(false); }}>
          <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>{editingUuid ? t("agents.editDialogTitle", { name: form.name }) : t("agents.createDialogTitle")}</DialogTitle>
              <DialogDescription>{t("agents.dialogDescription")}</DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <div className="space-y-1">
                <Label htmlFor="agent-name">{t("agents.nameLabel")}</Label>
                <Input id="agent-name" value={form.name} onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="agent-owner">{t("agents.ownerLabel")}</Label>
                <Select value={form.ownerUuid} onValueChange={(value) => setForm((prev) => ({ ...prev, ownerUuid: value }))}>
                  <SelectTrigger id="agent-owner">
                    <SelectValue placeholder={ownersLoading ? t("common.loading") : t("agents.noOwner")} />
                  </SelectTrigger>
                  <SelectContent>
                    {owners.map((owner) => (
                      <SelectItem key={owner.uuid} value={owner.uuid}>
                        {owner.name || owner.username || owner.email}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <AgentPermissionPicker preset={form.preset} permissions={form.permissions as never} onChange={handlePickerChange} />
              <div className="space-y-1">
                <Label htmlFor="agent-persona">{t("agents.personaLabel")}</Label>
                <Textarea
                  id="agent-persona"
                  value={form.persona}
                  onChange={(event) => setForm((prev) => ({ ...prev, persona: event.target.value }))}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="agent-system-prompt">{t("agents.systemPromptLabel")}</Label>
                <Textarea
                  id="agent-system-prompt"
                  value={form.systemPrompt}
                  onChange={(event) => setForm((prev) => ({ ...prev, systemPrompt: event.target.value }))}
                />
              </div>
              {dialogError && <p role="alert" className="text-sm text-destructive">{dialogError}</p>}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>
                {t("common.cancel")}
              </Button>
              <Button type="button" onClick={() => void handleSubmit()}>
                {editingUuid ? t("common.save") : t("common.create")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Delete confirmation (names the target agent) */}
        <ConfirmDialog
          open={pendingDelete !== null}
          onOpenChange={(next) => { if (!next) setPendingDelete(null); }}
          title={t("agents.deleteTitle")}
          description={t("agents.deleteDescription", { name: pendingDelete?.name ?? "" })}
          confirmLabel={t("agents.actions.delete")}
          onConfirm={() => void confirmDelete()}
        />
      </CardContent>
    </Card>
  );
}