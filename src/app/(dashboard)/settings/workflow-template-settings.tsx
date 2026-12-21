"use client";

// Workspace Settings → Workflow template. Manages the company default
// workflow template (metadata, ordered statuses, directed transitions and
// per-edge automation defaults) following the document-type settings pattern.
// Every save goes through PUT /api/settings/workflow-template, which
// increments the template revision exactly once; inherit-mode projects pick
// up the new revision while materialized overrides stay untouched.

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useTranslations } from "next-intl";
import { authFetch } from "@/lib/auth-client";
import {
  ArrowDown,
  ArrowUp,
  Archive,
  Loader2,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  archiveWorkflowTemplateStatus,
  deleteWorkflowTemplateStatus,
  fetchWorkflowTemplate,
  updateWorkflowTemplate,
  type WorkflowTemplateDetail,
} from "@/lib/workflow-template-client";
import { clientLogger } from "@/lib/logger-client";

interface WorkflowTemplateSettingsProps {
  canManage: boolean;
}

interface StatusRow {
  uuid: string | null;
  key: string;
  label: string;
  description: string | null;
  color: string | null;
  icon: string | null;
  lifecycleCategory: string;
  enterCoreStatus: string | null;
  isInitial: boolean;
  isTerminal: boolean;
  archived: boolean;
}

interface TransitionRow {
  key: string;
  label: string | null;
  fromKey: string;
  toKey: string;
  automationPolicy: string;
}

interface InUseConflict {
  mode: "archive" | "delete" | "save";
  statusUuid: string;
  statusKey: string;
  usageCount: number;
}

/** Lighten a #rrggbb hex towards white by `amount` (0-1) for dark-theme use. */
function liftHexForDark(hex: string, amount = 0.35): string {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return hex;
  const int = parseInt(match[1], 16);
  const r = (int >> 16) & 0xff;
  const g = (int >> 8) & 0xff;
  const b = int & 0xff;
  const lift = (c: number) => Math.round(c + (255 - c) * amount);
  return `#${((1 << 24) + (lift(r) << 16) + (lift(g) << 8) + lift(b)).toString(16).slice(1)}`;
}

/** Data-driven status colors cannot use `dark:` classes (inline styles carry
    no variants), so they are exposed as light/dark CSS custom properties and
    swapped by the scoped `.wf-status-swatch` rule in globals.css. */
function statusSwatchStyle(color: string | null): CSSProperties {
  const base = color ?? "#6B7280";
  return {
    "--swatch": base,
    "--swatch-dark": liftHexForDark(base),
  } as CSSProperties;
}

const LIFECYCLE_CATEGORIES = ["todo", "in_progress", "verification", "done", "closed"] as const;
const CORE_STATUSES = ["open", "assigned", "in_progress", "to_verify", "done", "closed"] as const;
const AUTOMATION_POLICIES = ["inherit", "agent_allowed", "manual_only", "final_completion_allowed"] as const;

export function WorkflowTemplateSettings({ canManage }: WorkflowTemplateSettingsProps) {
  const t = useTranslations();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  // Mutation controls fail closed until the current workspace identity proves
  // workspace-admin authority; the server-side route remains authoritative.
  const [workspaceAdmin, setWorkspaceAdmin] = useState(false);
  const [revision, setRevision] = useState(1);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [statuses, setStatuses] = useState<StatusRow[]>([]);
  const [transitions, setTransitions] = useState<TransitionRow[]>([]);
  const [archivedCount, setArchivedCount] = useState(0);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState(false);

  // Status create/edit dialog
  const [formOpen, setFormOpen] = useState(false);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [form, setForm] = useState<StatusRow | null>(null);

  // Transition create dialog
  const [transitionFormOpen, setTransitionFormOpen] = useState(false);
  const [editingTransitionIndex, setEditingTransitionIndex] = useState<number | null>(null);
  const [transitionForm, setTransitionForm] = useState<TransitionRow | null>(null);

  // Archive/delete confirm + in-use migration picker
  const [pendingRemoval, setPendingRemoval] = useState<{ mode: "archive" | "delete"; row: StatusRow } | null>(null);
  const [inUseConflict, setInUseConflict] = useState<InUseConflict | null>(null);
  const [migrationTarget, setMigrationTarget] = useState<string>("");
  const [removalBusy, setRemovalBusy] = useState(false);

  const applyDetail = (detail: WorkflowTemplateDetail) => {
    setRevision(detail.template.revision);
    setName(detail.template.name);
    setDescription(detail.template.description ?? "");
    const active: StatusRow[] = [];
    let archivedRows = 0;
    for (const s of detail.statuses) {
      if (s.archivedAt) {
        archivedRows += 1;
        continue;
      }
      active.push({
        uuid: s.uuid,
        key: s.key,
        label: s.label,
        description: s.description,
        color: s.color,
        icon: s.icon,
        lifecycleCategory: s.lifecycleCategory,
        enterCoreStatus: s.enterCoreStatus,
        isInitial: s.isInitial,
        isTerminal: s.isTerminal,
        archived: false,
      });
    }
    setStatuses(active);
    setArchivedCount(archivedRows);
    const keyByUuid = new Map(detail.statuses.map((s) => [s.uuid, s.key]));
    setTransitions(
      detail.transitions.map((tr) => ({
        key: tr.key,
        label: tr.label,
        fromKey: keyByUuid.get(tr.fromStatusUuid) ?? "",
        toKey: keyByUuid.get(tr.toStatusUuid) ?? "",
        automationPolicy: tr.automationPolicy,
      })),
    );
  };

  const load = async () => {
    setLoading(true);
    setLoadError(false);
    const result = await fetchWorkflowTemplate();
    if (result.ok) {
      applyDetail(result.data);
    } else {
      setLoadError(true);
    }
    setLoading(false);
  };

  useEffect(() => {
    let active = true;
    void authFetch("/api/auth/me", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return;
        const body = await response.json();
        if (active) setWorkspaceAdmin(body?.data?.user?.workspaceAdmin === true);
      })
      .catch(() => {
        // Safe default is read-only; template mutation remains server-gated.
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const effectiveCanManage = canManage && workspaceAdmin;

  const migrationCandidates = useMemo(() => {
    if (!inUseConflict) return [] as StatusRow[];
    return statuses.filter((s) => s.uuid && s.uuid !== inUseConflict.statusUuid);
  }, [inUseConflict, statuses]);

  // ===== Status editing =====

  const openCreateStatus = () => {
    setEditingIndex(null);
    setForm({
      uuid: null,
      key: "",
      label: "",
      description: null,
      color: "#6B7280",
      icon: null,
      lifecycleCategory: "todo",
      enterCoreStatus: null,
      isInitial: statuses.length === 0,
      isTerminal: false,
      archived: false,
    });
    setFormOpen(true);
  };

  const openEditStatus = (index: number) => {
    setEditingIndex(index);
    setForm({ ...statuses[index] });
    setFormOpen(true);
  };

  const handleSaveStatusForm = () => {
    if (!form) return;
    const key = form.key.trim().toLowerCase();
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(key)) {
      setActionError(t("settings.workflowTemplate.keyFormat"));
      return;
    }
    if (!form.label.trim()) {
      setActionError(t("settings.workflowTemplate.labelRequired"));
      return;
    }
    const duplicate = statuses.some(
      (s, i) => s.key === key && i !== editingIndex,
    );
    if (duplicate) {
      setActionError(t("settings.workflowTemplate.keyDuplicate"));
      return;
    }
    setActionError(null);
    const next = { ...form, key, label: form.label.trim() };
    setStatuses((prev) => {
      if (editingIndex === null) return [...prev, next];
      const copy = [...prev];
      copy[editingIndex] = next;
      return copy;
    });
    // Re-point transitions when an unsaved (new) row's key changes.
    setTransitions((prev) =>
      prev.map((tr) => {
        const priorKey = editingIndex !== null ? statuses[editingIndex]?.key : null;
        if (priorKey && priorKey !== key) {
          return {
            ...tr,
            fromKey: tr.fromKey === priorKey ? key : tr.fromKey,
            toKey: tr.toKey === priorKey ? key : tr.toKey,
          };
        }
        return tr;
      }),
    );
    setFormOpen(false);
    setForm(null);
  };

  const moveStatus = (index: number, delta: number) => {
    setStatuses((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [row] = copy.splice(index, 1);
      copy.splice(target, 0, row);
      return copy;
    });
  };

  // ===== Transitions =====

  const openCreateTransition = () => {
    setEditingTransitionIndex(null);
    setTransitionForm({
      key: "",
      label: "",
      fromKey: statuses[0]?.key ?? "",
      toKey: statuses[1]?.key ?? statuses[0]?.key ?? "",
      automationPolicy: "inherit",
    });
    setTransitionFormOpen(true);
  };

  const openEditTransition = (index: number) => {
    setEditingTransitionIndex(index);
    setTransitionForm({ ...transitions[index] });
    setTransitionFormOpen(true);
  };

  const handleSaveTransitionForm = () => {
    if (!transitionForm) return;
    const key = transitionForm.key.trim().toLowerCase();
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(key)) {
      setActionError(t("settings.workflowTemplate.keyFormat"));
      return;
    }
    if (transitionForm.fromKey === transitionForm.toKey) {
      setActionError(t("settings.workflowTemplate.selfLoop"));
      return;
    }
    const duplicateEdge = transitions.some(
      (tr, i) =>
        i !== editingTransitionIndex &&
        tr.fromKey === transitionForm.fromKey &&
        tr.toKey === transitionForm.toKey,
    );
    if (duplicateEdge) {
      setActionError(t("settings.workflowTemplate.duplicateEdge"));
      return;
    }
    const duplicateKey = transitions.some((tr, i) => tr.key === key && i !== editingTransitionIndex);
    if (duplicateKey) {
      setActionError(t("settings.workflowTemplate.transitionKeyDuplicate"));
      return;
    }
    setActionError(null);
    const next = { ...transitionForm, key };
    setTransitions((prev) => {
      if (editingTransitionIndex === null) return [...prev, next];
      const copy = [...prev];
      copy[editingTransitionIndex] = next;
      return copy;
    });
    setTransitionFormOpen(false);
    setTransitionForm(null);
  };

  // ===== Save (PUT) =====

  const buildPayload = (migrations?: Record<string, string>) => ({
    name,
    description: description || null,
    statuses: statuses.map((s, i) => ({
      uuid: s.uuid,
      key: s.key,
      label: s.label,
      description: s.description,
      color: s.color,
      icon: s.icon,
      sortOrder: i,
      lifecycleCategory: s.lifecycleCategory,
      enterCoreStatus: s.enterCoreStatus,
      isInitial: s.isInitial,
      isTerminal: s.isTerminal,
    })),
    transitions: transitions.map((tr, i) => ({
      key: tr.key,
      label: tr.label,
      fromKey: tr.fromKey,
      toKey: tr.toKey,
      sortOrder: i,
      automationPolicy: tr.automationPolicy,
    })),
    ...(migrations ? { statusMigrations: migrations } : {}),
  });

  const handleSave = async (migrations?: Record<string, string>) => {
    setSaving(true);
    setActionError(null);
    setSaveSuccess(false);
    try {
      const result = await updateWorkflowTemplate(buildPayload(migrations));
      if (result.ok) {
        applyDetail(result.data);
        setSaveSuccess(true);
        setInUseConflict(null);
      } else if (result.error.code === "STATUS_IN_USE" && result.error.statusUuid) {
        setInUseConflict({
          mode: "save",
          statusUuid: result.error.statusUuid,
          statusKey: result.error.statusKey ?? "",
          usageCount: result.error.usageCount ?? 0,
        });
        setMigrationTarget("");
      } else {
        setActionError(result.error.message || t("settings.workflowTemplate.saveFailed"));
      }
    } catch (error) {
      clientLogger.error("Failed to save workflow template:", error);
      setActionError(t("settings.workflowTemplate.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  // ===== Archive / delete =====

  const requestRemoval = (mode: "archive" | "delete", row: StatusRow) => {
    if (!row.uuid) {
      // Unsaved row — just drop it locally.
      setStatuses((prev) => prev.filter((s) => s !== row));
      return;
    }
    setPendingRemoval({ mode, row });
  };

  const confirmRemoval = async (target?: string) => {
    if (!pendingRemoval?.row.uuid) return;
    setRemovalBusy(true);
    setActionError(null);
    try {
      const uuid = pendingRemoval.row.uuid;
      const result =
        pendingRemoval.mode === "archive"
          ? await archiveWorkflowTemplateStatus(uuid, target ?? null)
          : await deleteWorkflowTemplateStatus(uuid, target ?? null);
      if (result.ok) {
        setPendingRemoval(null);
        setInUseConflict(null);
        await load();
      } else if (result.error.code === "STATUS_IN_USE") {
        setPendingRemoval(null);
        setInUseConflict({
          mode: pendingRemoval.mode,
          statusUuid: uuid,
          statusKey: result.error.statusKey ?? pendingRemoval.row.key,
          usageCount: result.error.usageCount ?? 0,
        });
        setMigrationTarget("");
      } else {
        setActionError(result.error.message);
        setPendingRemoval(null);
      }
    } catch (error) {
      clientLogger.error("Failed to remove workflow status:", error);
      setActionError(t("settings.workflowTemplate.saveFailed"));
      setPendingRemoval(null);
    } finally {
      setRemovalBusy(false);
    }
  };

  const confirmMigration = async () => {
    if (!inUseConflict || !migrationTarget) return;
    if (inUseConflict.mode === "save") {
      await handleSave({ [inUseConflict.statusUuid]: migrationTarget });
      return;
    }
    // Archive/delete retry: rebuild a synthetic pendingRemoval.
    const row = statuses.find((s) => s.uuid === inUseConflict.statusUuid);
    setRemovalBusy(true);
    setActionError(null);
    try {
      const result =
        inUseConflict.mode === "archive"
          ? await archiveWorkflowTemplateStatus(inUseConflict.statusUuid, migrationTarget)
          : await deleteWorkflowTemplateStatus(inUseConflict.statusUuid, migrationTarget);
      if (result.ok) {
        setInUseConflict(null);
        await load();
      } else {
        setActionError(result.error.message);
      }
    } catch (error) {
      clientLogger.error("Failed to migrate workflow status:", error);
      setActionError(t("settings.workflowTemplate.saveFailed"));
    } finally {
      setRemovalBusy(false);
    }
    void row;
  };

  // ===== Render =====

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        {t("settings.workflowTemplate.loading")}
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="flex items-center gap-3 py-6">
        <p className="text-sm text-destructive">{t("settings.workflowTemplate.loadFailed")}</p>
        <Button variant="outline" size="sm" onClick={() => void load()}>
          {t("settings.workflowTemplate.retry")}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <div>
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold text-foreground">
            {t("settings.workflowTemplate.title")}
          </h2>
          <Badge variant="secondary" className="text-[11px]">
            {t("settings.workflowTemplate.revision", { revision })}
          </Badge>
        </div>
        <p className="mt-1 text-[13px] text-muted-foreground">
          {t("settings.workflowTemplate.description")}
        </p>
      </div>

      {actionError && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive"
        >
          {actionError}
        </p>
      )}
      {saveSuccess && (
        <p className="rounded-lg border border-border bg-secondary px-3 py-2 text-[12px] text-foreground">
          {t("settings.workflowTemplate.saveSuccess")}
        </p>
      )}

      {/* Metadata */}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="workflow-template-name" className="text-[12px] font-medium text-muted-foreground">
            {t("settings.workflowTemplate.nameLabel")}
          </Label>
          <Input
            id="workflow-template-name"
            value={name}
            disabled={!effectiveCanManage}
            onChange={(e) => setName(e.target.value)}
            className="text-[13px]"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="workflow-template-description" className="text-[12px] font-medium text-muted-foreground">
            {t("settings.workflowTemplate.descriptionLabel")}
          </Label>
          <Input
            id="workflow-template-description"
            value={description}
            disabled={!effectiveCanManage}
            onChange={(e) => setDescription(e.target.value)}
            className="text-[13px]"
          />
        </div>
      </div>

      {/* Statuses */}
      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-medium text-foreground">
            {t("settings.workflowTemplate.statusesSection")}
          </h3>
          {effectiveCanManage && (
            <Button variant="outline" size="sm" className="h-8 gap-1 text-[12px]" onClick={openCreateStatus}>
              <Plus className="h-3.5 w-3.5" />
              {t("settings.workflowTemplate.addStatus")}
            </Button>
          )}
        </div>
        {archivedCount > 0 && (
          <p className="text-[11px] text-muted-foreground">
            {t("settings.workflowTemplate.archivedCount", { count: archivedCount })}
          </p>
        )}
        <div className="flex flex-col gap-2">
          {statuses.map((row, index) => (
            <div
              key={row.uuid ?? `new-${row.key}-${index}`}
              className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card px-3 py-2.5"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  className="wf-status-swatch h-3 w-3 flex-shrink-0 rounded-full border border-border"
                  style={statusSwatchStyle(row.color)}
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[13px] font-medium text-foreground">{row.label}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">{row.key}</span>
                    {row.isInitial && (
                      <Badge variant="outline" className="h-4 px-1 text-[10px]">
                        {t("settings.workflowTemplate.initialBadge")}
                      </Badge>
                    )}
                    {row.isTerminal && (
                      <Badge variant="outline" className="h-4 px-1 text-[10px]">
                        {t("settings.workflowTemplate.terminalBadge")}
                      </Badge>
                    )}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {t(`settings.workflowTemplate.categories.${row.lifecycleCategory}`)}
                  </div>
                </div>
              </div>
              {effectiveCanManage && (
                <div className="flex flex-shrink-0 items-center gap-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7"
                    disabled={index === 0}
                    aria-label={t("settings.workflowTemplate.moveUp", { label: row.label })}
                    onClick={() => moveStatus(index, -1)}
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7"
                    disabled={index === statuses.length - 1}
                    aria-label={t("settings.workflowTemplate.moveDown", { label: row.label })}
                    onClick={() => moveStatus(index, 1)}
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 gap-1 text-[12px]"
                    onClick={() => openEditStatus(index)}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    {t("settings.workflowTemplate.edit")}
                  </Button>
                  {row.uuid && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 gap-1 text-[12px] text-muted-foreground"
                      aria-label={t("settings.workflowTemplate.archiveStatus", { label: row.label })}
                      onClick={() => requestRemoval("archive", row)}
                    >
                      <Archive className="h-3.5 w-3.5" />
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 gap-1 text-[12px] text-destructive hover:text-destructive"
                    aria-label={t("settings.workflowTemplate.deleteStatus", { label: row.label })}
                    onClick={() => requestRemoval("delete", row)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Transitions */}
      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-medium text-foreground">
            {t("settings.workflowTemplate.transitionsSection")}
          </h3>
          {effectiveCanManage && (
            <Button
              variant="outline"
              size="sm"
              className="h-8 gap-1 text-[12px]"
              disabled={statuses.length < 2}
              onClick={openCreateTransition}
            >
              <Plus className="h-3.5 w-3.5" />
              {t("settings.workflowTemplate.addTransition")}
            </Button>
          )}
        </div>
        {transitions.length === 0 ? (
          <p className="text-[12px] italic text-muted-foreground">
            {t("settings.workflowTemplate.noTransitions")}
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {transitions.map((tr, index) => (
              <div
                key={`${tr.key}-${index}`}
                className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card px-3 py-2"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[12px]">
                  <span className="font-mono text-muted-foreground">{tr.key}</span>
                  <span className="text-foreground">
                    {tr.fromKey} → {tr.toKey}
                  </span>
                  <Badge variant="secondary" className="h-4 px-1 text-[10px]">
                    {t(`settings.workflowTemplate.policies.${tr.automationPolicy}`)}
                  </Badge>
                </div>
                {effectiveCanManage && (
                  <div className="flex flex-shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 gap-1 text-[12px]"
                      onClick={() => openEditTransition(index)}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 gap-1 text-[12px] text-destructive hover:text-destructive"
                      aria-label={t("settings.workflowTemplate.removeTransition", { key: tr.key })}
                      onClick={() => setTransitions((prev) => prev.filter((_, i) => i !== index))}
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {effectiveCanManage && (
        <div className="flex justify-end">
          <Button disabled={saving} onClick={() => void handleSave()} className="bg-primary text-primary-foreground">
            {saving ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {t("projectSettings.saving")}
              </>
            ) : (
              t("settings.workflowTemplate.saveTemplate")
            )}
          </Button>
        </div>
      )}

      {/* Status create/edit dialog */}
      <Dialog open={formOpen} onOpenChange={(next) => { setFormOpen(next); if (!next) setForm(null); }}>
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>
              {editingIndex === null
                ? t("settings.workflowTemplate.createStatusTitle")
                : t("settings.workflowTemplate.editStatusTitle")}
            </DialogTitle>
            <DialogDescription>{t("settings.workflowTemplate.statusFormDescription")}</DialogDescription>
          </DialogHeader>
          {form && (
            <div className="flex flex-col gap-4 py-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="wf-status-key" className="text-[12px] font-medium text-muted-foreground">
                  {t("settings.workflowTemplate.keyLabel")} *
                </Label>
                <Input
                  id="wf-status-key"
                  value={form.key}
                  disabled={!!form.uuid}
                  onChange={(e) => setForm({ ...form, key: e.target.value })}
                  placeholder={t("settings.workflowTemplate.keyPlaceholder")}
                  className="font-mono text-[13px]"
                />
                <p className="text-[11px] text-muted-foreground">
                  {form.uuid
                    ? t("settings.workflowTemplate.keyImmutableHint")
                    : t("settings.workflowTemplate.keyHint")}
                </p>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="wf-status-label" className="text-[12px] font-medium text-muted-foreground">
                  {t("settings.workflowTemplate.labelLabel")} *
                </Label>
                <Input
                  id="wf-status-label"
                  value={form.label}
                  onChange={(e) => setForm({ ...form, label: e.target.value })}
                  className="text-[13px]"
                />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="wf-status-color" className="text-[12px] font-medium text-muted-foreground">
                    {t("settings.workflowTemplate.colorLabel")}
                  </Label>
                  <Input
                    id="wf-status-color"
                    value={form.color ?? ""}
                    onChange={(e) => setForm({ ...form, color: e.target.value || null })}
                    placeholder="#6B7280"
                    className="font-mono text-[13px]"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label className="text-[12px] font-medium text-muted-foreground">
                    {t("settings.workflowTemplate.categoryLabel")}
                  </Label>
                  <Select
                    value={form.lifecycleCategory}
                    onValueChange={(value) => setForm({ ...form, lifecycleCategory: value })}
                  >
                    <SelectTrigger className="border-border">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {LIFECYCLE_CATEGORIES.map((cat) => (
                        <SelectItem key={cat} value={cat}>
                          {t(`settings.workflowTemplate.categories.${cat}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label className="text-[12px] font-medium text-muted-foreground">
                  {t("settings.workflowTemplate.enterCoreStatusLabel")}
                </Label>
                <Select
                  value={form.enterCoreStatus ?? "none"}
                  onValueChange={(value) =>
                    setForm({ ...form, enterCoreStatus: value === "none" ? null : value })
                  }
                >
                  <SelectTrigger className="border-border">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">{t("settings.workflowTemplate.enterCoreStatusNone")}</SelectItem>
                    {CORE_STATUSES.map((cs) => (
                      <SelectItem key={cs} value={cs}>
                        {t(`settings.workflowTemplate.coreStatuses.${cs}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center justify-between gap-4 rounded-xl border border-border p-3">
                <Label htmlFor="wf-status-initial" className="text-[13px] font-medium text-foreground">
                  {t("settings.workflowTemplate.initialLabel")}
                </Label>
                <Switch
                  id="wf-status-initial"
                  checked={form.isInitial}
                  onCheckedChange={(checked) => setForm({ ...form, isInitial: checked })}
                />
              </div>
              <div className="flex items-center justify-between gap-4 rounded-xl border border-border p-3">
                <Label htmlFor="wf-status-terminal" className="text-[13px] font-medium text-foreground">
                  {t("settings.workflowTemplate.terminalLabel")}
                </Label>
                <Switch
                  id="wf-status-terminal"
                  checked={form.isTerminal}
                  onCheckedChange={(checked) => setForm({ ...form, isTerminal: checked })}
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setFormOpen(false)} className="border-border">
              {t("common.cancel")}
            </Button>
            <Button onClick={handleSaveStatusForm} className="bg-primary text-primary-foreground">
              {t("settings.workflowTemplate.saveStatus")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Transition create/edit dialog */}
      <Dialog
        open={transitionFormOpen}
        onOpenChange={(next) => { setTransitionFormOpen(next); if (!next) setTransitionForm(null); }}
      >
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>
              {editingTransitionIndex === null
                ? t("settings.workflowTemplate.createTransitionTitle")
                : t("settings.workflowTemplate.editTransitionTitle")}
            </DialogTitle>
            <DialogDescription>{t("settings.workflowTemplate.transitionFormDescription")}</DialogDescription>
          </DialogHeader>
          {transitionForm && (
            <div className="flex flex-col gap-4 py-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="wf-transition-key" className="text-[12px] font-medium text-muted-foreground">
                  {t("settings.workflowTemplate.keyLabel")} *
                </Label>
                <Input
                  id="wf-transition-key"
                  value={transitionForm.key}
                  onChange={(e) => setTransitionForm({ ...transitionForm, key: e.target.value })}
                  placeholder={t("settings.workflowTemplate.transitionKeyPlaceholder")}
                  className="font-mono text-[13px]"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="wf-transition-label" className="text-[12px] font-medium text-muted-foreground">
                  {t("settings.workflowTemplate.labelLabel")}
                </Label>
                <Input
                  id="wf-transition-label"
                  value={transitionForm.label ?? ""}
                  onChange={(e) => setTransitionForm({ ...transitionForm, label: e.target.value })}
                  className="text-[13px]"
                />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label className="text-[12px] font-medium text-muted-foreground">
                    {t("settings.workflowTemplate.fromLabel")}
                  </Label>
                  <Select
                    value={transitionForm.fromKey}
                    onValueChange={(value) => setTransitionForm({ ...transitionForm, fromKey: value })}
                  >
                    <SelectTrigger className="border-border">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {statuses.map((s) => (
                        <SelectItem key={s.key} value={s.key}>
                          {s.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label className="text-[12px] font-medium text-muted-foreground">
                    {t("settings.workflowTemplate.toLabel")}
                  </Label>
                  <Select
                    value={transitionForm.toKey}
                    onValueChange={(value) => setTransitionForm({ ...transitionForm, toKey: value })}
                  >
                    <SelectTrigger className="border-border">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {statuses.map((s) => (
                        <SelectItem key={s.key} value={s.key}>
                          {s.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label className="text-[12px] font-medium text-muted-foreground">
                  {t("settings.workflowTemplate.automationPolicyLabel")}
                </Label>
                <Select
                  value={transitionForm.automationPolicy}
                  onValueChange={(value) => setTransitionForm({ ...transitionForm, automationPolicy: value })}
                >
                  <SelectTrigger className="border-border">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {AUTOMATION_POLICIES.map((policy) => (
                      <SelectItem key={policy} value={policy}>
                        {t(`settings.workflowTemplate.policies.${policy}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-muted-foreground">
                  {t("settings.workflowTemplate.automationPolicyHint")}
                </p>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setTransitionFormOpen(false)} className="border-border">
              {t("common.cancel")}
            </Button>
            <Button onClick={handleSaveTransitionForm} className="bg-primary text-primary-foreground">
              {t("settings.workflowTemplate.saveTransition")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Archive/delete confirm */}
      <AlertDialog open={pendingRemoval !== null} onOpenChange={(next) => { if (!next) setPendingRemoval(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingRemoval?.mode === "archive"
                ? t("settings.workflowTemplate.archiveTitle")
                : t("settings.workflowTemplate.deleteTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingRemoval?.mode === "archive"
                ? t("settings.workflowTemplate.archiveDescription", { label: pendingRemoval.row.label })
                : t("settings.workflowTemplate.deleteDescription", { label: pendingRemoval?.row.label ?? "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={removalBusy}
              onClick={() => void confirmRemoval()}
            >
              {pendingRemoval?.mode === "archive"
                ? t("settings.workflowTemplate.archiveConfirm")
                : t("settings.workflowTemplate.deleteConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* In-use migration target picker */}
      <AlertDialog open={inUseConflict !== null} onOpenChange={(next) => { if (!next) setInUseConflict(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("settings.workflowTemplate.inUseTitle", { label: inUseConflict?.statusKey ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings.workflowTemplate.inUseDescription", {
                count: inUseConflict?.usageCount ?? 0,
                label: inUseConflict?.statusKey ?? "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label className="text-[12px] font-medium text-muted-foreground">
              {t("settings.workflowTemplate.migrationTargetLabel")}
            </Label>
            <Select value={migrationTarget} onValueChange={setMigrationTarget}>
              <SelectTrigger className="border-border">
                <SelectValue placeholder={t("settings.workflowTemplate.migrationTargetPlaceholder")} />
              </SelectTrigger>
              <SelectContent>
                {migrationCandidates.map((s) => (
                  <SelectItem key={s.uuid} value={s.uuid!}>
                    {s.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-[11px] text-muted-foreground">
              {t("settings.workflowTemplate.migrationTargetHint")}
            </p>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={!migrationTarget || removalBusy}
              onClick={() => void confirmMigration()}
            >
              {t("settings.workflowTemplate.migrateConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
