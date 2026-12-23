"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import {
  Archive,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Bot,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { authFetch } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
  getWorkflowStatusDisplayLabel,
  statusSwatchStyle,
  type EffectiveWorkflowSnapshot,
  type WorkflowBindingItem,
  type WorkflowStatusItem,
  type WorkflowTransitionItem,
} from "@/lib/workflow-client";
import {
  getAgentInstancesAction,
  getDeveloperAgentsAction,
} from "../tasks/[taskUuid]/actions";
import type { InstanceCandidate } from "@/components/agent-presence/instance-picker";

interface ProjectWorkflowTabProps {
  projectUuid: string;
  canEdit: boolean;
  onWorkflowChanged?: () => void;
}

interface AgentOption {
  uuid: string;
  name: string;
}

interface ResetColumn {
  uuid: string;
  key: string;
  label: string;
  lifecycleCategory: string;
  archived: boolean;
  taskCount: number;
  targets: Array<{ uuid: string; key: string; label: string }>;
  defaultTargetUuid: string | null;
  blocked: boolean;
}

interface ResetPlan {
  columns: ResetColumn[];
  templateError: string | null;
  canReset: boolean;
}

/** API failures carry `error: { code, message }`; only the message is renderable. */
function apiErrorMessage(
  body: { error?: string | { message?: string } } | null | undefined,
  fallback: string,
): string {
  const error = body?.error;
  return (typeof error === "string" ? error : error?.message) || fallback;
}

const LIFECYCLE_CATEGORIES = ["todo", "in_progress", "verification", "done", "closed"] as const;
const CORE_STATUSES = ["open", "assigned", "in_progress", "to_verify", "done", "closed"] as const;
const AUTOMATION_MODES = ["manual_gates", "agent_handoff", "full_auto"] as const;
const AUTOMATION_POLICIES = [
  "inherit",
  "agent_allowed",
  "manual_only",
  "final_completion_allowed",
] as const;

const NONE_VALUE = "__none__";

export function ProjectWorkflowTab({
  projectUuid,
  canEdit,
  onWorkflowChanged,
}: ProjectWorkflowTabProps) {
  const t = useTranslations();
  const [workflow, setWorkflow] = useState<EffectiveWorkflowSnapshot | null>(null);
  const [agents, setAgents] = useState<AgentOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Automation settings local state
  const [automationMode, setAutomationMode] = useState<string>("manual_gates");
  const [automationBudget, setAutomationBudget] = useState<string>("8");

  // Status create/edit modal state
  const [statusDialogOpen, setStatusDialogOpen] = useState(false);
  const [editingStatus, setEditingStatus] = useState<WorkflowStatusItem | null>(null);
  const [statusKey, setStatusKey] = useState("");
  const [statusLabel, setStatusLabel] = useState("");
  const [statusColor, setStatusColor] = useState("#2563EB");
  const [statusCategory, setStatusCategory] = useState<string>("in_progress");
  const [statusEnterCore, setStatusEnterCore] = useState<string>(NONE_VALUE);
  const [statusIsInitial, setStatusIsInitial] = useState(false);
  const [statusIsTerminal, setStatusIsTerminal] = useState(false);

  // Delete-in-use migration modal
  const [deleteTarget, setDeleteTarget] = useState<WorkflowStatusItem | null>(null);
  const [migrationTargetUuid, setMigrationTargetUuid] = useState<string>("");

  // Transition create/edit modal
  const [transitionDialogOpen, setTransitionDialogOpen] = useState(false);
  const [editingTransition, setEditingTransition] = useState<WorkflowTransitionItem | null>(null);
  const [edgeFromUuid, setEdgeFromUuid] = useState("");
  const [edgeToUuid, setEdgeToUuid] = useState("");
  const [edgeKey, setEdgeKey] = useState("");
  const [edgeLabel, setEdgeLabel] = useState("");
  const [edgePolicy, setEdgePolicy] = useState("inherit");

  // Agent binding modal
  const [bindingStatus, setBindingStatus] = useState<WorkflowStatusItem | null>(null);
  const [primaryAgentUuid, setPrimaryAgentUuid] = useState<string>(NONE_VALUE);
  const [primaryInstanceUuid, setPrimaryInstanceUuid] = useState<string>(NONE_VALUE);
  const [backupAgentUuid, setBackupAgentUuid] = useState<string>(NONE_VALUE);
  const [backupInstanceUuid, setBackupInstanceUuid] = useState<string>(NONE_VALUE);
  const [bindingInstructions, setBindingInstructions] = useState("");
  const [bindingEnabled, setBindingEnabled] = useState(true);
  const [primaryInstances, setPrimaryInstances] = useState<InstanceCandidate[]>([]);
  const [backupInstances, setBackupInstances] = useState<InstanceCandidate[]>([]);

  // Reset to template modal
  const [resetOpen, setResetOpen] = useState(false);
  const [resetPlan, setResetPlan] = useState<ResetPlan | null>(null);
  const [resetMigrationMap, setResetMigrationMap] = useState<Record<string, string>>({});

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [wfRes, agentsRes] = await Promise.all([
        authFetch(`/api/projects/${projectUuid}/workflow`),
        getDeveloperAgentsAction(),
      ]);
      const wfBody = await wfRes.json();
      if (!wfRes.ok || !wfBody?.success) {
        setError(apiErrorMessage(wfBody, t("projectSettings.workflow.loadFailed")));
        return;
      }
      const wf = wfBody.data.workflow as EffectiveWorkflowSnapshot;
      setWorkflow(wf);
      setAutomationMode(wf.automationMode);
      setAutomationBudget(String(wf.automationMaxConsecutive ?? 8));
      setAgents((agentsRes.agents ?? []).map((a) => ({ uuid: a.uuid, name: a.name })));
    } catch {
      setError(t("projectSettings.workflow.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [projectUuid, t]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const activeStatuses = useMemo(
    () =>
      (workflow?.statuses ?? [])
        .filter((s) => !s.archivedAt)
        .slice()
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [workflow?.statuses],
  );

  const statusByUuid = useMemo(
    () => new Map(activeStatuses.map((s) => [s.uuid, s])),
    [activeStatuses],
  );

  const bindingByStatusUuid = useMemo(() => {
    const map = new Map<string, WorkflowBindingItem>();
    for (const b of workflow?.bindings ?? []) {
      map.set(b.statusUuid, b);
    }
    return map;
  }, [workflow?.bindings]);

  const agentNameByUuid = useMemo(
    () => new Map(agents.map((a) => [a.uuid, a.name])),
    [agents],
  );

  const applyWorkflowResponse = (wf: EffectiveWorkflowSnapshot) => {
    setWorkflow(wf);
    setAutomationMode(wf.automationMode);
    setAutomationBudget(String(wf.automationMaxConsecutive ?? 8));
    onWorkflowChanged?.();
  };

  const handleMaterializeOrSaveAutomation = async () => {
    setBusy(true);
    setError(null);
    try {
      const parsedBudget = Number.parseInt(automationBudget, 10);
      const res = await authFetch(`/api/projects/${projectUuid}/workflow/override`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          automationMode,
          automationMaxConsecutive: Number.isNaN(parsedBudget) ? 8 : parsedBudget,
        }),
      });
      const body = await res.json();
      if (!res.ok || !body?.success) {
        const msg = apiErrorMessage(body, t("projectSettings.workflow.saveFailed"));
        setError(msg);
        toast.error(msg);
        return;
      }
      applyWorkflowResponse(body.data.workflow);
      toast.success(t("projectSettings.workflow.saved"));
    } finally {
      setBusy(false);
    }
  };

  const openCreateStatus = () => {
    setEditingStatus(null);
    setStatusKey("");
    setStatusLabel("");
    setStatusColor("#2563EB");
    setStatusCategory("in_progress");
    setStatusEnterCore(NONE_VALUE);
    setStatusIsInitial(false);
    setStatusIsTerminal(false);
    setStatusDialogOpen(true);
  };

  const openEditStatus = (status: WorkflowStatusItem) => {
    setEditingStatus(status);
    setStatusKey(status.key);
    setStatusLabel(status.label);
    setStatusColor(status.color || "#6B7280");
    setStatusCategory(status.lifecycleCategory);
    setStatusEnterCore(status.enterCoreStatus ?? NONE_VALUE);
    setStatusIsInitial(status.isInitial);
    setStatusIsTerminal(status.isTerminal);
    setStatusDialogOpen(true);
  };

  const handleSaveStatus = async () => {
    if (!statusLabel.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const enterCoreStatus = statusEnterCore === NONE_VALUE ? null : statusEnterCore;
      const res = editingStatus
        ? await authFetch(
            `/api/projects/${projectUuid}/workflow/statuses/${editingStatus.uuid}`,
            {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                label: statusLabel.trim(),
                color: statusColor.trim() || null,
                lifecycleCategory: statusCategory,
                enterCoreStatus,
                isInitial: statusIsInitial,
                isTerminal: statusIsTerminal,
              }),
            },
          )
        : await authFetch(`/api/projects/${projectUuid}/workflow/statuses`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              key: statusKey.trim().toLowerCase(),
              label: statusLabel.trim(),
              color: statusColor.trim() || null,
              sortOrder: activeStatuses.length,
              lifecycleCategory: statusCategory,
              enterCoreStatus,
              isInitial: statusIsInitial,
              isTerminal: statusIsTerminal,
            }),
          });
      const body = await res.json();
      if (!res.ok || !body?.success) {
        const msg = apiErrorMessage(body, t("projectSettings.workflow.saveFailed"));
        setError(msg);
        toast.error(msg);
        return;
      }
      applyWorkflowResponse(body.data.workflow);
      setStatusDialogOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const handleMoveStatus = async (index: number, direction: -1 | 1) => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= activeStatuses.length) return;
    const current = activeStatuses[index];
    const swapWith = activeStatuses[targetIndex];
    const currentOrder = current.sortOrder === swapWith.sortOrder ? index : current.sortOrder;
    const swapOrder = current.sortOrder === swapWith.sortOrder ? targetIndex : swapWith.sortOrder;

    setBusy(true);
    setError(null);
    try {
      const res1 = await authFetch(
        `/api/projects/${projectUuid}/workflow/statuses/${current.uuid}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sortOrder: swapOrder }),
        },
      );
      const body1 = await res1.json();
      if (!res1.ok || !body1?.success) {
        toast.error(body1?.error || t("projectSettings.workflow.saveFailed"));
        return;
      }
      // After copy-on-first-edit, UUIDs may have remapped; resolve swapWith by key.
      const updatedWf = body1.data.workflow as EffectiveWorkflowSnapshot;
      const remappedSwap = updatedWf.statuses.find((s) => s.key === swapWith.key);
      if (!remappedSwap) {
        applyWorkflowResponse(updatedWf);
        return;
      }
      const res2 = await authFetch(
        `/api/projects/${projectUuid}/workflow/statuses/${remappedSwap.uuid}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sortOrder: currentOrder }),
        },
      );
      const body2 = await res2.json();
      if (res2.ok && body2?.success) {
        applyWorkflowResponse(body2.data.workflow);
      } else {
        applyWorkflowResponse(updatedWf);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleArchiveStatus = async (status: WorkflowStatusItem) => {
    setBusy(true);
    setError(null);
    try {
      const res = await authFetch(
        `/api/projects/${projectUuid}/workflow/statuses/${status.uuid}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ archived: true }),
        },
      );
      const body = await res.json();
      if (!res.ok || !body?.success) {
        const msg = apiErrorMessage(body, t("projectSettings.workflow.saveFailed"));
        setError(msg);
        toast.error(msg);
        return;
      }
      applyWorkflowResponse(body.data.workflow);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteStatus = async (
    status: WorkflowStatusItem,
    migrationTarget?: string,
  ) => {
    setBusy(true);
    setError(null);
    try {
      const res = await authFetch(
        `/api/projects/${projectUuid}/workflow/statuses/${status.uuid}`,
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            migrationTarget ? { migrationTargetStatusUuid: migrationTarget } : {},
          ),
        },
      );
      const body = await res.json();
      if (!res.ok || !body?.success) {
        if (body?.code === "status_in_use" && !migrationTarget) {
          const candidates = activeStatuses.filter(
            (s) => s.uuid !== status.uuid && s.lifecycleCategory === status.lifecycleCategory,
          );
          setDeleteTarget(status);
          setMigrationTargetUuid(candidates[0]?.uuid ?? "");
          return;
        }
        const msg = apiErrorMessage(body, t("projectSettings.workflow.saveFailed"));
        setError(msg);
        toast.error(msg);
        return;
      }
      setDeleteTarget(null);
      setMigrationTargetUuid("");
      applyWorkflowResponse(body.data.workflow);
    } finally {
      setBusy(false);
    }
  };

  const openCreateTransition = () => {
    setEditingTransition(null);
    setEdgeFromUuid(activeStatuses[0]?.uuid ?? "");
    setEdgeToUuid(activeStatuses[1]?.uuid ?? activeStatuses[0]?.uuid ?? "");
    setEdgeKey("");
    setEdgeLabel("");
    setEdgePolicy("inherit");
    setTransitionDialogOpen(true);
  };

  const openEditTransition = (edge: WorkflowTransitionItem) => {
    setEditingTransition(edge);
    setEdgeFromUuid(edge.fromStatusUuid);
    setEdgeToUuid(edge.toStatusUuid);
    setEdgeKey(edge.key);
    setEdgeLabel(edge.label ?? "");
    setEdgePolicy(edge.automationPolicy);
    setTransitionDialogOpen(true);
  };

  const saveTransitionsList = async (nextEdges: WorkflowTransitionItem[]) => {
    setBusy(true);
    setError(null);
    try {
      const payload = nextEdges.map((edge, idx) => {
        const fromStatus = statusByUuid.get(edge.fromStatusUuid);
        const toStatus = statusByUuid.get(edge.toStatusUuid);
        return {
          key: edge.key,
          label: edge.label,
          fromStatusKey: fromStatus?.key,
          toStatusKey: toStatus?.key,
          fromStatusUuid: edge.fromStatusUuid,
          toStatusUuid: edge.toStatusUuid,
          sortOrder: idx,
          automationPolicy: edge.automationPolicy,
        };
      });
      const res = await authFetch(`/api/projects/${projectUuid}/workflow/transitions`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transitions: payload }),
      });
      const body = await res.json();
      if (!res.ok || !body?.success) {
        const msg = apiErrorMessage(body, t("projectSettings.workflow.saveFailed"));
        setError(msg);
        toast.error(msg);
        return false;
      }
      applyWorkflowResponse(body.data.workflow);
      return true;
    } finally {
      setBusy(false);
    }
  };

  const handleSaveTransition = async () => {
    if (!workflow) return;
    if (edgeFromUuid === edgeToUuid) {
      toast.error(t("projectSettings.workflow.selfLoopError"));
      return;
    }
    const existing = workflow.transitions.filter((tItem) => tItem.uuid !== editingTransition?.uuid);
    if (
      existing.some(
        (tItem) => tItem.fromStatusUuid === edgeFromUuid && tItem.toStatusUuid === edgeToUuid,
      )
    ) {
      toast.error(t("projectSettings.workflow.duplicateEdgeError"));
      return;
    }

    const fromKey = statusByUuid.get(edgeFromUuid)?.key ?? "from";
    const toKey = statusByUuid.get(edgeToUuid)?.key ?? "to";
    const resolvedKey = edgeKey.trim().toLowerCase() || `${fromKey}_to_${toKey}`;

    const nextEdge: WorkflowTransitionItem = {
      uuid: editingTransition?.uuid ?? "pending",
      key: resolvedKey,
      label: edgeLabel.trim() || null,
      fromStatusUuid: edgeFromUuid,
      toStatusUuid: edgeToUuid,
      sortOrder: editingTransition?.sortOrder ?? existing.length,
      automationPolicy: edgePolicy,
    };

    const ok = await saveTransitionsList([...existing, nextEdge]);
    if (ok) {
      setTransitionDialogOpen(false);
    }
  };

  const handleRemoveTransition = async (edgeUuid: string) => {
    if (!workflow) return;
    await saveTransitionsList(workflow.transitions.filter((tItem) => tItem.uuid !== edgeUuid));
  };

  const loadInstancesForAgent = useCallback(
    async (agentUuid: string, setter: (items: InstanceCandidate[]) => void) => {
      if (agentUuid === NONE_VALUE) {
        setter([]);
        return;
      }
      const res = await getAgentInstancesAction(agentUuid, projectUuid);
      setter(res.instances ?? []);
    },
    [projectUuid],
  );

  const openBindingDialog = async (status: WorkflowStatusItem) => {
    const existing = bindingByStatusUuid.get(status.uuid);
    setBindingStatus(status);
    setBindingEnabled(existing ? existing.enabled : true);
    setBindingInstructions(existing?.instructions ?? "");

    const pAgent = existing?.primaryAgentUuid ?? NONE_VALUE;
    const pInst = existing?.primaryAgentInstanceUuid ?? NONE_VALUE;
    const bAgent = existing?.backupAgentUuid ?? NONE_VALUE;
    const bInst = existing?.backupAgentInstanceUuid ?? NONE_VALUE;

    setPrimaryAgentUuid(pAgent);
    setPrimaryInstanceUuid(pInst);
    setBackupAgentUuid(bAgent);
    setBackupInstanceUuid(bInst);

    if (pAgent !== NONE_VALUE) {
      await loadInstancesForAgent(pAgent, setPrimaryInstances);
    } else {
      setPrimaryInstances([]);
    }
    if (bAgent !== NONE_VALUE) {
      await loadInstancesForAgent(bAgent, setBackupInstances);
    } else {
      setBackupInstances([]);
    }
  };

  const handleSaveBinding = async () => {
    if (!bindingStatus) return;
    setBusy(true);
    setError(null);
    try {
      const payload = {
        primaryAgentUuid:
          primaryInstanceUuid === NONE_VALUE && primaryAgentUuid !== NONE_VALUE
            ? primaryAgentUuid
            : null,
        primaryAgentInstanceUuid:
          primaryInstanceUuid !== NONE_VALUE ? primaryInstanceUuid : null,
        backupAgentUuid:
          backupInstanceUuid === NONE_VALUE && backupAgentUuid !== NONE_VALUE
            ? backupAgentUuid
            : null,
        backupAgentInstanceUuid:
          backupInstanceUuid !== NONE_VALUE ? backupInstanceUuid : null,
        instructions: bindingInstructions.trim() || null,
        enabled: bindingEnabled,
      };
      const res = await authFetch(
        `/api/projects/${projectUuid}/workflow/statuses/${bindingStatus.uuid}/agent-binding`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      const body = await res.json();
      if (!res.ok || !body?.success) {
        const msg = apiErrorMessage(body, t("projectSettings.workflow.saveFailed"));
        setError(msg);
        toast.error(msg);
        return;
      }
      applyWorkflowResponse(body.data.workflow);
      setBindingStatus(null);
      toast.success(t("projectSettings.workflow.bindingSaved"));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveBinding = async () => {
    if (!bindingStatus) return;
    setBusy(true);
    setError(null);
    try {
      const res = await authFetch(
        `/api/projects/${projectUuid}/workflow/statuses/${bindingStatus.uuid}/agent-binding`,
        { method: "DELETE" },
      );
      const body = await res.json();
      if (!res.ok || !body?.success) {
        toast.error(apiErrorMessage(body, t("projectSettings.workflow.saveFailed")));
        return;
      }
      applyWorkflowResponse(body.data.workflow);
      setBindingStatus(null);
    } finally {
      setBusy(false);
    }
  };

  const openResetDialog = async () => {
    setResetPlan(null);
    setResetMigrationMap({});
    setResetOpen(true);
    const fail = (message: string) => {
      setResetOpen(false);
      setError(message);
      toast.error(message);
    };
    try {
      const res = await authFetch(`/api/projects/${projectUuid}/workflow/reset`);
      const body = await res.json();
      if (!res.ok || !body?.success || !Array.isArray(body.data?.columns)) {
        fail(apiErrorMessage(body, t("projectSettings.workflow.resetFailed")));
        return;
      }
      const plan = body.data as ResetPlan;
      const defaultMap: Record<string, string> = {};
      for (const column of plan.columns) {
        if (column.defaultTargetUuid) defaultMap[column.uuid] = column.defaultTargetUuid;
      }
      setResetMigrationMap(defaultMap);
      setResetPlan(plan);
    } catch {
      fail(t("projectSettings.workflow.resetFailed"));
    }
  };

  const handleConfirmReset = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await authFetch(`/api/projects/${projectUuid}/workflow/reset`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true, migrationMap: resetMigrationMap }),
      });
      const body = await res.json();
      if (!res.ok || !body?.success) {
        const msg = apiErrorMessage(body, t("projectSettings.workflow.resetFailed"));
        setError(msg);
        toast.error(msg);
        return;
      }
      applyWorkflowResponse(body.data.workflow);
      setResetOpen(false);
      toast.success(t("projectSettings.workflow.resetSuccess"));
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        {t("projectSettings.workflow.loading")}
      </div>
    );
  }

  if (!workflow) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {error || t("projectSettings.workflow.loadFailed")}
      </p>
    );
  }

  const isOverride = workflow.mode === "override";

  return (
    <div className="flex flex-col gap-6" data-testid="project-workflow-tab">
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {error}
        </p>
      )}

      {/* Inheritance / Override provenance banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/40 p-4">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <Badge
              variant={isOverride ? "default" : "secondary"}
              data-testid="workflow-mode-badge"
            >
              {isOverride
                ? t("projectSettings.workflow.modeOverride")
                : t("projectSettings.workflow.modeInherit")}
            </Badge>
            {isOverride && workflow.templateRevisionAtOverride != null && (
              <span className="text-xs text-muted-foreground">
                {t("projectSettings.workflow.overrideRevision", {
                  revision: workflow.templateRevisionAtOverride,
                })}
              </span>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {isOverride
              ? t("projectSettings.workflow.overrideDescription")
              : t("projectSettings.workflow.inheritDescription")}
          </p>
        </div>
        {canEdit && (
          <div className="flex items-center gap-2">
            {!isOverride ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={handleMaterializeOrSaveAutomation}
              >
                {t("projectSettings.workflow.customizeProject")}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={openResetDialog}
                className="gap-1.5"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {t("projectSettings.workflow.resetToTemplate")}
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Automation mode & loop guard */}
      <div className="flex flex-col gap-3 rounded-xl border border-border p-4">
        <h4 className="text-sm font-semibold text-foreground">
          {t("projectSettings.workflow.automationSettings")}
        </h4>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label className="text-xs text-muted-foreground">
              {t("projectSettings.workflow.automationModeLabel")}
            </Label>
            <Select
              value={automationMode}
              onValueChange={setAutomationMode}
              disabled={!canEdit || busy}
            >
              <SelectTrigger aria-label={t("projectSettings.workflow.automationModeLabel")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {AUTOMATION_MODES.map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    {t(`projectSettings.workflow.automationModes.${mode}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label className="text-xs text-muted-foreground">
              {t("projectSettings.workflow.automationBudgetLabel")}
            </Label>
            <Input
              type="number"
              min={1}
              max={20}
              aria-label={t("projectSettings.workflow.automationBudgetLabel")}
              value={automationBudget}
              onChange={(e) => setAutomationBudget(e.target.value)}
              disabled={!canEdit || busy}
            />
          </div>
        </div>
        {automationMode === "full_auto" && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-[#332a12] dark:text-[#E0B44E]">
            {t("projectSettings.workflow.fullAutoNotice")}
          </p>
        )}
        {canEdit && (
          <Button
            size="sm"
            className="w-fit"
            disabled={busy}
            onClick={handleMaterializeOrSaveAutomation}
          >
            {t("projectSettings.workflow.saveAutomation")}
          </Button>
        )}
      </div>

      <Separator />

      {/* Ordered Statuses / Columns */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <div>
            <h4 className="text-sm font-semibold text-foreground">
              {t("projectSettings.workflow.statusesTitle")}
            </h4>
            <p className="text-xs text-muted-foreground">
              {t("projectSettings.workflow.statusesDescription")}
            </p>
          </div>
          {canEdit && (
            <Button size="sm" variant="outline" onClick={openCreateStatus} disabled={busy}>
              <Plus className="mr-1.5 h-3.5 w-3.5" />
              {t("projectSettings.workflow.addStatus")}
            </Button>
          )}
        </div>

        <div className="space-y-2">
          {activeStatuses.map((status, idx) => {
            const binding = bindingByStatusUuid.get(status.uuid);
            const hasBinding = Boolean(
              binding?.enabled &&
                (binding.primaryAgentUuid ||
                  binding.primaryAgentInstanceUuid ||
                  binding.backupAgentUuid ||
                  binding.backupAgentInstanceUuid),
            );
            const primaryLabel = binding?.primaryAgentUuid
              ? agentNameByUuid.get(binding.primaryAgentUuid)
              : binding?.primaryAgentInstanceUuid
                ? t("projectSettings.workflow.pinnedInstance")
                : null;

            return (
              <div
                key={status.uuid}
                data-testid={`workflow-status-row-${status.key}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card p-3"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className="wf-status-swatch h-3 w-3 shrink-0 rounded-full"
                    style={statusSwatchStyle(status.color)}
                  />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium text-foreground">
                        {getWorkflowStatusDisplayLabel(status, t)}
                      </span>
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {status.key}
                      </Badge>
                      <Badge variant="secondary" className="text-[10px]">
                        {t(`projectSettings.workflow.categories.${status.lifecycleCategory}`)}
                      </Badge>
                      {status.isInitial && (
                        <Badge variant="secondary" className="text-[10px]">
                          {t("projectSettings.workflow.initialBadge")}
                        </Badge>
                      )}
                      {status.isTerminal && (
                        <Badge variant="secondary" className="text-[10px]">
                          {t("projectSettings.workflow.terminalBadge")}
                        </Badge>
                      )}
                      {hasBinding && (
                        <Badge className="gap-1 bg-primary/10 text-[10px] text-primary hover:bg-primary/10">
                          <Bot className="h-3 w-3" />
                          {primaryLabel ?? t("projectSettings.workflow.agentBound")}
                        </Badge>
                      )}
                    </div>
                  </div>
                </div>

                {canEdit && (
                  <div className="flex items-center gap-1">
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7"
                      disabled={busy || idx === 0}
                      onClick={() => handleMoveStatus(idx, -1)}
                      aria-label={t("projectSettings.workflow.moveUp")}
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7"
                      disabled={busy || idx === activeStatuses.length - 1}
                      onClick={() => handleMoveStatus(idx, 1)}
                      aria-label={t("projectSettings.workflow.moveDown")}
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 gap-1 px-2 text-xs"
                      disabled={busy}
                      onClick={() => openBindingDialog(status)}
                    >
                      <Bot className="h-3.5 w-3.5" />
                      {t("projectSettings.workflow.bindAgent")}
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7"
                      disabled={busy}
                      onClick={() => openEditStatus(status)}
                      aria-label={t("common.edit")}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7"
                      disabled={busy}
                      onClick={() => handleArchiveStatus(status)}
                      aria-label={t("projectSettings.workflow.archiveStatus")}
                    >
                      <Archive className="h-3.5 w-3.5" />
                    </Button>
                    {!status.isSystemSeeded && (
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7 text-destructive hover:text-destructive"
                        disabled={busy}
                        onClick={() => handleDeleteStatus(status)}
                        aria-label={t("common.delete")}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <Separator />

      {/* Directed Transitions */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <div>
            <h4 className="text-sm font-semibold text-foreground">
              {t("projectSettings.workflow.transitionsTitle")}
            </h4>
            <p className="text-xs text-muted-foreground">
              {t("projectSettings.workflow.transitionsDescription")}
            </p>
          </div>
          {canEdit && (
            <Button size="sm" variant="outline" onClick={openCreateTransition} disabled={busy}>
              <Plus className="mr-1.5 h-3.5 w-3.5" />
              {t("projectSettings.workflow.addTransition")}
            </Button>
          )}
        </div>

        <div className="space-y-2">
          {workflow.transitions.map((edge) => {
            const fromStatus = statusByUuid.get(edge.fromStatusUuid);
            const toStatus = statusByUuid.get(edge.toStatusUuid);
            return (
              <div
                key={edge.uuid}
                className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card p-3"
              >
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-medium text-foreground">
                    {fromStatus ? getWorkflowStatusDisplayLabel(fromStatus, t) : edge.fromStatusUuid}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
                  <span className="font-medium text-foreground">
                    {toStatus ? getWorkflowStatusDisplayLabel(toStatus, t) : edge.toStatusUuid}
                  </span>
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {edge.key}
                  </Badge>
                  <Badge variant="secondary" className="text-[10px]">
                    {t(`projectSettings.workflow.policies.${edge.automationPolicy}`)}
                  </Badge>
                </div>
                {canEdit && (
                  <div className="flex items-center gap-1">
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7"
                      disabled={busy}
                      onClick={() => openEditTransition(edge)}
                      aria-label={t("common.edit")}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7 text-destructive hover:text-destructive"
                      disabled={busy}
                      onClick={() => handleRemoveTransition(edge.uuid)}
                      aria-label={t("common.delete")}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Create / Edit Status Dialog */}
      <Dialog open={statusDialogOpen} onOpenChange={setStatusDialogOpen}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>
              {editingStatus
                ? t("projectSettings.workflow.editStatusTitle")
                : t("projectSettings.workflow.addStatusTitle")}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {!editingStatus && (
              <div className="space-y-1.5">
                <Label>{t("projectSettings.workflow.statusKeyLabel")}</Label>
                <Input
                  value={statusKey}
                  onChange={(e) => setStatusKey(e.target.value)}
                  placeholder={t("projectSettings.workflow.statusKeyPlaceholder")}
                />
              </div>
            )}
            <div className="space-y-1.5">
              <Label>{t("projectSettings.workflow.statusLabelInput")}</Label>
              <Input
                value={statusLabel}
                onChange={(e) => setStatusLabel(e.target.value)}
                placeholder={t("projectSettings.workflow.statusLabelPlaceholder")}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>{t("projectSettings.workflow.statusColorLabel")}</Label>
                <Input
                  value={statusColor}
                  onChange={(e) => setStatusColor(e.target.value)}
                  placeholder="#2563EB"
                />
              </div>
              <div className="space-y-1.5">
                <Label>{t("projectSettings.workflow.lifecycleCategoryLabel")}</Label>
                <Select value={statusCategory} onValueChange={setStatusCategory}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {LIFECYCLE_CATEGORIES.map((cat) => (
                      <SelectItem key={cat} value={cat}>
                        {t(`projectSettings.workflow.categories.${cat}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>{t("projectSettings.workflow.enterCoreStatusLabel")}</Label>
              <Select value={statusEnterCore} onValueChange={setStatusEnterCore}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE_VALUE}>
                    {t("projectSettings.workflow.enterCoreAuto")}
                  </SelectItem>
                  {CORE_STATUSES.map((cs) => (
                    <SelectItem key={cs} value={cs}>
                      {cs}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center justify-between">
              <Label>{t("projectSettings.workflow.isInitialLabel")}</Label>
              <Switch checked={statusIsInitial} onCheckedChange={setStatusIsInitial} />
            </div>
            <div className="flex items-center justify-between">
              <Label>{t("projectSettings.workflow.isTerminalLabel")}</Label>
              <Switch checked={statusIsTerminal} onCheckedChange={setStatusIsTerminal} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setStatusDialogOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              onClick={handleSaveStatus}
              disabled={busy || !statusLabel.trim() || (!editingStatus && !statusKey.trim())}
            >
              {t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete-in-use Migration Dialog */}
      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>{t("projectSettings.workflow.migrateStatusTitle")}</DialogTitle>
            <DialogDescription>
              {t("projectSettings.workflow.migrateStatusDescription", {
                status: deleteTarget ? getWorkflowStatusDisplayLabel(deleteTarget, t) : "",
              })}
            </DialogDescription>
          </DialogHeader>
          <Select value={migrationTargetUuid} onValueChange={setMigrationTargetUuid}>
            <SelectTrigger>
              <SelectValue placeholder={t("projectSettings.workflow.selectMigrationTarget")} />
            </SelectTrigger>
            <SelectContent>
              {activeStatuses
                .filter(
                  (s) =>
                    deleteTarget &&
                    s.uuid !== deleteTarget.uuid &&
                    s.lifecycleCategory === deleteTarget.lifecycleCategory,
                )
                .map((s) => (
                  <SelectItem key={s.uuid} value={s.uuid}>
                    {getWorkflowStatusDisplayLabel(s, t)}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={busy || !migrationTargetUuid || !deleteTarget}
              onClick={() => deleteTarget && handleDeleteStatus(deleteTarget, migrationTargetUuid)}
            >
              {t("projectSettings.workflow.confirmDeleteMigrate")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Create / Edit Transition Dialog */}
      <Dialog open={transitionDialogOpen} onOpenChange={setTransitionDialogOpen}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>
              {editingTransition
                ? t("projectSettings.workflow.editTransitionTitle")
                : t("projectSettings.workflow.addTransitionTitle")}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>{t("projectSettings.workflow.fromStatusLabel")}</Label>
                <Select value={edgeFromUuid} onValueChange={setEdgeFromUuid}>
                  <SelectTrigger aria-label={t("projectSettings.workflow.fromStatusLabel")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {activeStatuses.map((s) => (
                      <SelectItem key={s.uuid} value={s.uuid}>
                        {getWorkflowStatusDisplayLabel(s, t)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>{t("projectSettings.workflow.toStatusLabel")}</Label>
                <Select value={edgeToUuid} onValueChange={setEdgeToUuid}>
                  <SelectTrigger aria-label={t("projectSettings.workflow.toStatusLabel")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {activeStatuses.map((s) => (
                      <SelectItem key={s.uuid} value={s.uuid}>
                        {getWorkflowStatusDisplayLabel(s, t)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>{t("projectSettings.workflow.transitionKeyLabel")}</Label>
                <Input
                  value={edgeKey}
                  onChange={(e) => setEdgeKey(e.target.value)}
                  placeholder={t("projectSettings.workflow.transitionKeyPlaceholder")}
                />
              </div>
              <div className="space-y-1.5">
                <Label>{t("projectSettings.workflow.transitionLabelInput")}</Label>
                <Input
                  value={edgeLabel}
                  onChange={(e) => setEdgeLabel(e.target.value)}
                  placeholder={t("projectSettings.workflow.transitionLabelPlaceholder")}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>{t("projectSettings.workflow.automationPolicyLabel")}</Label>
              <Select value={edgePolicy} onValueChange={setEdgePolicy}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {AUTOMATION_POLICIES.map((pol) => (
                    <SelectItem key={pol} value={pol}>
                      {t(`projectSettings.workflow.policies.${pol}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTransitionDialogOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button onClick={handleSaveTransition} disabled={busy || !edgeFromUuid || !edgeToUuid}>
              {t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Agent Binding Dialog */}
      <Dialog
        open={bindingStatus !== null}
        onOpenChange={(open) => {
          if (!open) setBindingStatus(null);
        }}
      >
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>
              {t("projectSettings.workflow.bindAgentTitle", {
                status: bindingStatus ? getWorkflowStatusDisplayLabel(bindingStatus, t) : "",
              })}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <Label>{t("projectSettings.workflow.bindingEnabledLabel")}</Label>
              <Switch checked={bindingEnabled} onCheckedChange={setBindingEnabled} />
            </div>

            <div className="space-y-1.5">
              <Label>{t("projectSettings.workflow.primaryAgentLabel")}</Label>
              <Select
                value={primaryAgentUuid}
                onValueChange={async (val) => {
                  setPrimaryAgentUuid(val);
                  setPrimaryInstanceUuid(NONE_VALUE);
                  await loadInstancesForAgent(val, setPrimaryInstances);
                }}
              >
                <SelectTrigger aria-label={t("projectSettings.workflow.primaryAgentLabel")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE_VALUE}>
                    {t("projectSettings.workflow.noAgent")}
                  </SelectItem>
                  {agents.map((a) => (
                    <SelectItem key={a.uuid} value={a.uuid}>
                      {a.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {primaryInstances.length > 0 && (
              <div className="space-y-1.5">
                <Label>{t("projectSettings.workflow.primaryInstanceLabel")}</Label>
                <Select value={primaryInstanceUuid} onValueChange={setPrimaryInstanceUuid}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE_VALUE}>
                      {t("projectSettings.workflow.anyInstance")}
                    </SelectItem>
                    {primaryInstances
                      .filter((inst) => inst.agentInstanceUuid)
                      .map((inst) => (
                        <SelectItem
                          key={inst.agentInstanceUuid!}
                          value={inst.agentInstanceUuid!}
                        >
                          {inst.host}
                          {inst.cwd ? ` (${inst.cwd})` : ""} —{" "}
                          {inst.effectiveStatus === "online"
                            ? t("workflowBoard.agentOnline")
                            : t("workflowBoard.agentOffline")}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="space-y-1.5">
              <Label>{t("projectSettings.workflow.backupAgentLabel")}</Label>
              <Select
                value={backupAgentUuid}
                onValueChange={async (val) => {
                  setBackupAgentUuid(val);
                  setBackupInstanceUuid(NONE_VALUE);
                  await loadInstancesForAgent(val, setBackupInstances);
                }}
              >
                <SelectTrigger aria-label={t("projectSettings.workflow.backupAgentLabel")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE_VALUE}>
                    {t("projectSettings.workflow.noAgent")}
                  </SelectItem>
                  {agents.map((a) => (
                    <SelectItem key={a.uuid} value={a.uuid}>
                      {a.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {backupInstances.length > 0 && (
              <div className="space-y-1.5">
                <Label>{t("projectSettings.workflow.backupInstanceLabel")}</Label>
                <Select value={backupInstanceUuid} onValueChange={setBackupInstanceUuid}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE_VALUE}>
                      {t("projectSettings.workflow.anyInstance")}
                    </SelectItem>
                    {backupInstances
                      .filter((inst) => inst.agentInstanceUuid)
                      .map((inst) => (
                        <SelectItem
                          key={inst.agentInstanceUuid!}
                          value={inst.agentInstanceUuid!}
                        >
                          {inst.host}
                          {inst.cwd ? ` (${inst.cwd})` : ""}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="space-y-1.5">
              <Label>{t("projectSettings.workflow.instructionsLabel")}</Label>
              <Textarea
                rows={3}
                value={bindingInstructions}
                onChange={(e) => setBindingInstructions(e.target.value)}
                placeholder={t("projectSettings.workflow.instructionsPlaceholder")}
              />
            </div>
          </div>
          <DialogFooter className="flex-wrap justify-between gap-2">
            {bindingStatus && bindingByStatusUuid.has(bindingStatus.uuid) && (
              <Button variant="destructive" onClick={handleRemoveBinding} disabled={busy}>
                {t("projectSettings.workflow.removeBinding")}
              </Button>
            )}
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setBindingStatus(null)}>
                {t("common.cancel")}
              </Button>
              <Button
                onClick={handleSaveBinding}
                disabled={
                  busy ||
                  (primaryAgentUuid === NONE_VALUE && primaryInstanceUuid === NONE_VALUE)
                }
              >
                {t("common.save")}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reset to Template AlertDialog */}
      <AlertDialog open={resetOpen} onOpenChange={setResetOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("projectSettings.workflow.resetConfirmTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("projectSettings.workflow.resetConfirmDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {!resetPlan && (
            <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t("projectSettings.workflow.loading")}
            </div>
          )}
          {resetPlan && !resetPlan.canReset && (
            <div role="alert" className="space-y-2 rounded-lg bg-destructive/10 p-3 text-xs text-destructive">
              <p className="font-medium">{t("projectSettings.workflow.resetBlockedTitle")}</p>
              {resetPlan.templateError && (
                <p>{t("projectSettings.workflow.resetTemplateInvalid", { reason: resetPlan.templateError })}</p>
              )}
              {resetPlan.columns
                .filter((column) => column.blocked)
                .map((column) => (
                  <p key={column.uuid}>
                    {t("projectSettings.workflow.resetColumnBlocked", {
                      column: getWorkflowStatusDisplayLabel(column, t),
                      count: column.taskCount,
                      category: t(`projectSettings.workflow.categories.${column.lifecycleCategory}`),
                    })}
                  </p>
                ))}
            </div>
          )}
          {resetPlan && (
            <div className="max-h-[50vh] space-y-2 overflow-y-auto py-2">
              {resetPlan.columns
                .filter((column) => column.targets.length > 0)
                .map((column) => (
                  <div key={column.uuid} className="flex items-center justify-between gap-3 text-xs">
                    <span className="min-w-0 font-medium text-foreground">
                      {getWorkflowStatusDisplayLabel(column, t)}{" "}
                      <span className="font-normal text-muted-foreground">
                        {t("projectSettings.workflow.resetTaskCount", { count: column.taskCount })}
                      </span>
                    </span>
                    <Select
                      value={resetMigrationMap[column.uuid] ?? ""}
                      onValueChange={(val) =>
                        setResetMigrationMap((prev) => ({ ...prev, [column.uuid]: val }))
                      }
                    >
                      <SelectTrigger className="w-[200px] shrink-0">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {column.targets.map((target) => (
                          <SelectItem key={target.uuid} value={target.uuid}>
                            {getWorkflowStatusDisplayLabel(target, t)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ))}
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={handleConfirmReset} disabled={busy || !resetPlan?.canReset}>
              {t("projectSettings.workflow.resetToTemplate")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
