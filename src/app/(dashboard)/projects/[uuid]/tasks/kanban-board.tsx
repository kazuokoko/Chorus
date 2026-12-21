"use client";

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useTranslations } from "next-intl";
import {
  DragDropContext,
  Droppable,
  Draggable,
  DropResult,
} from "@hello-pangea/dnd";
import { PresenceIndicator } from "@/components/ui/presence-indicator";
import { Lock, TriangleAlert, Monitor, PauseCircle, X } from "lucide-react";
import { AssigneeInstanceLine } from "@/components/agent-presence";
import { AgentAvatar } from "@/components/ui/agent-avatar";
import { UserIdentityAvatar as UserAvatar } from "@/components/user-identity-avatar";
import { isAgentAssignee } from "@/lib/assignee-identity";
import { motion, LayoutGroup } from "framer-motion";
import { ANIM } from "@/lib/animation";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import {
  transitionTaskWorkflowAction,
  fetchTasksAction,
  getProjectWorkflowAction,
} from "./actions";
import {
  findDirectedTransition,
  getWorkflowStatusDisplayLabel,
  resolveTaskColumnStatusUuid,
  statusSwatchStyle,
  type EffectiveWorkflowSnapshot,
  type WorkflowBindingSummary,
} from "@/lib/workflow-client";
import { clientLogger } from "@/lib/logger-client";
import { TaskDetailPanel } from "./task-detail-panel";
import { getBatchWorkerCountsAction } from "./session-actions";
import { useRealtimeEntityTypeEvent } from "@/contexts/realtime-context";
import { useCanEditProject } from "@/contexts/project-access-context";
import { taskMatchesScope, type TaskScopeFilter } from "./task-scope-filter";

interface Task {
  uuid: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  storyPoints: number | null;
  proposalUuid: string | null;
  ideaUuid?: string | null;
  workflowStatusUuid?: string | null;
  workflowAutomation?: {
    consecutiveAutomatedCount: number;
    pausedAt: string | null;
  } | null;
  assignee: {
    type: string;
    uuid: string;
    name: string;
    avatarSeed?: string | null;
    assignedAt: string | null;
    assignedBy: { type: string; uuid: string; name: string } | null;
    // Present only when type === "agent_instance": the pinned (host, cwd) place.
    instance?: { agentUuid: string; host: string; cwd: string | null };
  } | null;
  dependsOn?: { uuid: string; title: string; status: string }[];
  acceptanceStatus?: string;
  acceptanceSummary?: { total: number; required: number; passed: number; failed: number; pending: number; requiredPassed: number; requiredFailed: number; requiredPending: number };
}

interface BlockerInfo {
  uuid: string;
  title: string;
  status: string;
  assignee: { type: string; uuid: string; name: string } | null;
  sessionCheckin: { sessionUuid: string; sessionName: string } | null;
}

interface KanbanBoardProps {
  projectUuid: string;
  initialTasks: Task[];
  initialWorkflow: EffectiveWorkflowSnapshot;
  initialBindingSummaries: Record<string, WorkflowBindingSummary>;
  currentUserUuid: string;
  selectedTaskUuid?: string | null;
  onTaskSelect: (taskUuid: string) => void;
  onPanelClose: () => void;
  scopeFilter?: TaskScopeFilter | null;
}

// Status color configuration
const statusColors: Record<string, string> = {
  open: "bg-[#FFF3E0] dark:bg-[#3a2a12] text-[#E65100] dark:text-[#F0A050]",
  assigned: "bg-[#E3F2FD] dark:bg-[#13253a] text-[#1976D2] dark:text-[#5AA9F0]",
  in_progress: "bg-[#E8F5E9] dark:bg-[#14281a] text-[#5A9E6F] dark:text-[#6FD19A]",
  to_verify: "bg-[#F3E5F5] dark:bg-[#281630] text-[#7B1FA2] dark:text-[#C98FE0]",
  done: "bg-[#E0F2F1] dark:bg-[#12292a] text-[#00796B] dark:text-[#4FD1C0]",
  closed: "bg-[#F5F5F5] dark:bg-[#1e1e20] text-[#9A9A9A]",
};

// Status to i18n key mapping
const statusI18nKeys: Record<string, string> = {
  open: "open",
  assigned: "assigned",
  in_progress: "inProgress",
  to_verify: "toVerify",
  done: "done",
  closed: "closed",
};

// Blocker status badge colors
const blockerStatusColors: Record<string, string> = {
  in_progress: "bg-[#FFF3E0] dark:bg-[#3a2a12] text-[#E65100] dark:text-[#F0A050]",
  assigned: "bg-[#E8F5E9] dark:bg-[#14281a] text-[#2E7D32] dark:text-[#5FD07E]",
  open: "bg-[#F5F5F5] dark:bg-[#1e1e20] text-muted-foreground",
  to_verify: "bg-[#E3F2FD] dark:bg-[#13253a] text-[#1565C0] dark:text-[#5AA9F0]",
};

function isTaskBlocked(task: Task): boolean {
  if (!task.dependsOn || task.dependsOn.length === 0) return false;
  return task.dependsOn.some(
    (dep) => dep.status !== "done" && dep.status !== "closed"
  );
}

function getUnresolvedDeps(task: Task): { uuid: string; title: string; status: string }[] {
  if (!task.dependsOn) return [];
  return task.dependsOn.filter(
    (dep) => dep.status !== "done" && dep.status !== "closed"
  );
}

export function KanbanBoard({
  projectUuid,
  initialTasks,
  initialWorkflow,
  initialBindingSummaries,
  currentUserUuid,
  selectedTaskUuid,
  onTaskSelect,
  onPanelClose,
  scopeFilter,
}: KanbanBoardProps) {
  const t = useTranslations();
  // Viewers can browse the board but not drag tasks between columns.
  const canEdit = useCanEditProject();
  const [tasks, setTasks] = useState<Task[]>(initialTasks);
  const [workflow, setWorkflow] = useState<EffectiveWorkflowSnapshot>(initialWorkflow);
  const [bindingSummaries, setBindingSummaries] = useState<Record<string, WorkflowBindingSummary>>(
    initialBindingSummaries,
  );
  const [workerCounts, setWorkerCounts] = useState<Record<string, number>>({});
  const [forceDialogOpen, setForceDialogOpen] = useState(false);
  const [forceDialogTask, setForceDialogTask] = useState<Task | null>(null);
  const [forceDialogTargetStatusUuid, setForceDialogTargetStatusUuid] = useState<string | null>(null);
  const [forceDialogBlockers, setForceDialogBlockers] = useState<BlockerInfo[]>([]);
  const [gateDialogOpen, setGateDialogOpen] = useState(false);
  const [gateDialogCriteria, setGateDialogCriteria] = useState<Array<{ uuid: string; description: string; required: boolean; status: string; evidence: string | null }>>([]);
  const [forceMoving, setForceMoving] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [transitionError, setTransitionError] = useState<string | null>(null);

  const refetchWorkflow = useCallback(async () => {
    const result = await getProjectWorkflowAction(projectUuid);
    if (result.success) {
      setWorkflow(result.data.workflow);
      setBindingSummaries(result.data.bindingSummaries);
    }
  }, [projectUuid]);

  // Refetch tasks locally — no router.refresh() needed
  const refetchTasks = useCallback(async () => {
    const result = await fetchTasksAction(projectUuid);
    if (result.success) {
      const filtered = scopeFilter
        ? result.data.filter(task => taskMatchesScope(task, scopeFilter))
        : result.data;
      setTasks(filtered);
      // Also refresh worker counts with the new task list
      const wcResult = await getBatchWorkerCountsAction(filtered.map((t) => t.uuid));
      if (wcResult.success && wcResult.data) {
        setWorkerCounts(wcResult.data);
      }
    }
  }, [projectUuid, scopeFilter]);

  // SSE: refresh tasks on task events and workflow config on project events
  useRealtimeEntityTypeEvent("task", refetchTasks);
  useRealtimeEntityTypeEvent("project", refetchWorkflow);

  // Refetch when proposal filter changes (immediate response, no SSE needed)
  // NOTE: We intentionally do NOT sync from initialTasks prop because pushState
  // sidebar navigation triggers Next.js soft re-render, producing a stale
  // initialTasks snapshot that overwrites fresher SSE-fetched data.
  const filterRef = useRef(scopeFilter);
  useEffect(() => {
    if (filterRef.current !== scopeFilter) {
      filterRef.current = scopeFilter;
      refetchTasks();
    }
  }, [scopeFilter, refetchTasks]);

  // Fetch active worker counts in a single batch query instead of N individual calls
  useEffect(() => {
    if (initialTasks.length === 0) return;

    getBatchWorkerCountsAction(initialTasks.map((t) => t.uuid)).then((result) => {
      if (result.success && result.data) {
        setWorkerCounts(result.data);
      }
    });
  }, [initialTasks]);

  // Derive selectedTask from current tasks — always in sync
  const selectedTask = useMemo(
    () => (selectedTaskUuid ? tasks.find((t) => t.uuid === selectedTaskUuid) ?? null : null),
    [selectedTaskUuid, tasks]
  );

  const columns = useMemo(
    () =>
      workflow.statuses
        .filter((s) => !s.archivedAt)
        .slice()
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [workflow.statuses],
  );

  const tasksByColumn = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const col of columns) {
      map.set(col.uuid, []);
    }
    for (const task of tasks) {
      const colUuid = resolveTaskColumnStatusUuid(task, columns);
      if (colUuid && map.has(colUuid)) {
        map.get(colUuid)!.push(task);
      }
    }
    return map;
  }, [tasks, columns]);

  const getColumnHours = (columnTasks: Task[]) => {
    return columnTasks.reduce(
      (sum, task) => sum + (task.storyPoints || 0),
      0,
    );
  };

  const formatRejectionMessage = useCallback(
    (code?: string, fallback?: string) => {
      switch (code) {
        case "stale_source":
          return t("workflowBoard.staleSource");
        case "automation_paused":
          return t("workflowBoard.automationPausedError");
        case "workflow_actor_denied":
          return t("workflowBoard.actorDenied");
        case "acceptance_criteria_not_ready":
          return t("workflowBoard.criteriaNotReady");
        case "invalid_transition":
          return t("workflowBoard.invalidTransitionGeneric");
        default:
          return fallback || t("workflowBoard.transitionFailed");
      }
    },
    [t],
  );

  const handleDragStart = () => {
    setIsDragging(true);
    setTransitionError(null);
  };

  const handleDragEnd = async (result: DropResult) => {
    setIsDragging(false);
    const { destination, source, draggableId } = result;

    // Dropped outside a column
    if (!destination) return;

    // Dropped in the same place
    if (
      destination.droppableId === source.droppableId &&
      destination.index === source.index
    ) {
      return;
    }

    const taskUuid = draggableId;
    const sourceStatusUuid = source.droppableId;
    const targetStatusUuid = destination.droppableId;

    // No manual task ordering within a column in v1
    if (sourceStatusUuid === targetStatusUuid) {
      return;
    }

    const task = tasks.find((t) => t.uuid === taskUuid);
    if (!task) return;

    const fromStatus = columns.find((c) => c.uuid === sourceStatusUuid);
    const toStatus = columns.find((c) => c.uuid === targetStatusUuid);
    if (!fromStatus || !toStatus) return;

    // Client-side edge check before server round trip
    const allowedEdge = findDirectedTransition(workflow, sourceStatusUuid, targetStatusUuid);
    if (!allowedEdge) {
      const msg = t("workflowBoard.invalidTransition", {
        from: getWorkflowStatusDisplayLabel(fromStatus, t),
        to: getWorkflowStatusDisplayLabel(toStatus, t),
      });
      setTransitionError(msg);
      toast.error(msg);
      return;
    }

    // Optimistically update the workflowStatusUuid
    const prevWorkflowStatusUuid = task.workflowStatusUuid;
    setTasks((prev) =>
      prev.map((t) =>
        t.uuid === taskUuid ? { ...t, workflowStatusUuid: targetStatusUuid } : t,
      ),
    );

    const expectedWorkflowStatusUuid = task.workflowStatusUuid ?? sourceStatusUuid;
    const result2 = await transitionTaskWorkflowAction({
      taskUuid,
      targetStatusUuid,
      expectedWorkflowStatusUuid,
      projectUuid,
    });

    if (!result2.success) {
      // Revert optimistic update
      setTasks((prev) =>
        prev.map((t) =>
          t.uuid === taskUuid ? { ...t, workflowStatusUuid: prevWorkflowStatusUuid } : t,
        ),
      );

      if ("blocked" in result2 && result2.blocked && "blockers" in result2) {
        setForceDialogTask(task);
        setForceDialogTargetStatusUuid(targetStatusUuid);
        setForceDialogBlockers(result2.blockers as BlockerInfo[]);
        setForceDialogOpen(true);
        return;
      }

      if ("gateBlocked" in result2 && result2.gateBlocked) {
        const criteria = "unresolvedCriteria" in result2 && Array.isArray(result2.unresolvedCriteria) ? result2.unresolvedCriteria : [];
        setGateDialogCriteria(criteria as Array<{ uuid: string; description: string; required: boolean; status: string; evidence: string | null }>);
        setGateDialogOpen(true);
        return;
      }

      const code = "rejectionCode" in result2 ? result2.rejectionCode : undefined;
      const msg = formatRejectionMessage(code, result2.error);
      setTransitionError(msg);
      toast.error(msg);
      if (code === "stale_source") {
        refetchTasks();
      }
    } else {
      refetchTasks();
    }
  };

  const handleForceMove = async () => {
    if (!forceDialogTask || !forceDialogTargetStatusUuid) return;
    setForceMoving(true);
    try {
      const result = await transitionTaskWorkflowAction({
        taskUuid: forceDialogTask.uuid,
        targetStatusUuid: forceDialogTargetStatusUuid,
        expectedWorkflowStatusUuid: forceDialogTask.workflowStatusUuid ?? undefined,
        projectUuid,
        force: true,
      });
      if (result.success) {
        setForceDialogOpen(false);
        setForceDialogTask(null);
        setForceDialogTargetStatusUuid(null);
        setForceDialogBlockers([]);
        refetchTasks();
      } else {
        const msg = formatRejectionMessage(
          "rejectionCode" in result ? result.rejectionCode : undefined,
          result.error,
        );
        setTransitionError(msg);
        toast.error(msg);
        clientLogger.error("Failed to force move task:", result.error);
      }
    } finally {
      setForceMoving(false);
    }
  };

  const handleForceMoveCancel = () => {
    setForceDialogOpen(false);
    setForceDialogTask(null);
    setForceDialogTargetStatusUuid(null);
    setForceDialogBlockers([]);
  };

  return (
    <>
    {transitionError && (
      <div
        role="alert"
        className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
      >
        <span className="flex items-center gap-2">
          <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
          {transitionError}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-5 w-5 text-destructive hover:text-destructive"
          onClick={() => setTransitionError(null)}
          aria-label={t("common.close")}
        >
          <X className="h-3 w-3" />
        </Button>
      </div>
    )}
    <DragDropContext onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
      <LayoutGroup>
      <div className="flex flex-1 gap-4 overflow-x-auto pb-4">
        {columns.map((column) => {
          const columnTasks = tasksByColumn.get(column.uuid) ?? [];
          const columnHours = getColumnHours(columnTasks);
          const binding = bindingSummaries[column.uuid];
          const showBinding = Boolean(binding?.enabled && (binding.primary || binding.backup));
          return (
            <div
              key={column.uuid}
              data-testid={`kanban-column-${column.key}`}
              className="flex w-[300px] flex-shrink-0 flex-col rounded-xl bg-secondary p-4"
            >
              {/* Column Header */}
              <div className="mb-4 flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="wf-status-swatch h-2.5 w-2.5 shrink-0 rounded-full"
                    style={statusSwatchStyle(column.color)}
                  />
                  <h3 className="truncate font-medium text-foreground">
                    {getWorkflowStatusDisplayLabel(column, t)}
                  </h3>
                  <span className="rounded-full bg-card px-2 py-0.5 text-xs font-medium text-muted-foreground">
                    {columnTasks.length}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {showBinding && binding && (
                    <div
                      className="flex items-center gap-1"
                      data-testid={`column-binding-${column.key}`}
                    >
                      {binding.primary && (
                        <span
                          className="relative inline-flex items-center"
                          title={`${binding.primary.name} (${binding.primary.online ? t("workflowBoard.agentOnline") : t("workflowBoard.agentOffline")})`}
                        >
                          <AgentAvatar
                            name={binding.primary.name}
                            size={20}
                            className="rounded-full ring-1 ring-border"
                          />
                          <span
                            className={`absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full ring-1 ring-card ${
                              binding.primary.online
                                ? "bg-emerald-500"
                                : "bg-amber-500 dark:bg-amber-400"
                            }`}
                          />
                        </span>
                      )}
                      {binding.backup && (!binding.primary || !binding.primary.online) && (
                        <span
                          className="relative inline-flex items-center"
                          title={`${t("workflowBoard.backupAgent")}: ${binding.backup.name} (${binding.backup.online ? t("workflowBoard.agentOnline") : t("workflowBoard.agentOffline")})`}
                        >
                          <AgentAvatar
                            name={binding.backup.name}
                            size={18}
                            className="rounded-full opacity-90 ring-1 ring-border"
                          />
                          <span
                            className={`absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full ring-1 ring-card ${
                              binding.backup.online
                                ? "bg-emerald-500"
                                : "bg-muted-foreground"
                            }`}
                          />
                        </span>
                      )}
                    </div>
                  )}
                  {columnHours > 0 && (
                    <span className="flex items-center gap-1 text-xs text-[#9A9A9A]">
                      <svg
                        xmlns="http://www.w3.org/2000/svg"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="h-3 w-3"
                      >
                        <circle cx="12" cy="12" r="10" />
                        <polyline points="12 6 12 12 16 14" />
                      </svg>
                      {columnHours}h
                    </span>
                  )}
                </div>
              </div>

              {/* Droppable Area */}
              <Droppable droppableId={column.uuid}>
                {(provided, snapshot) => (
                  <div
                    ref={provided.innerRef}
                    {...provided.droppableProps}
                    className={`flex-1 space-y-3 overflow-y-auto min-h-[100px] rounded-lg pt-3 pr-3 transition-colors ${
                      snapshot.isDraggingOver ? "bg-border" : ""
                    }`}
                  >
                    {columnTasks.length === 0 && !snapshot.isDraggingOver ? (
                      <div
                        className="flex h-24 items-center justify-center rounded-lg border-2 border-dashed border-border text-sm text-[#9A9A9A]"
                      >
                        {t("tasks.noTasks")}
                      </div>
                    ) : (
                      columnTasks.map((task, index) => {
                        const blocked = isTaskBlocked(task);
                        const unresolvedDeps = blocked ? getUnresolvedDeps(task) : [];
                        const blockerNames = unresolvedDeps.map((d) => d.title).join(", ");

                        return (
                        <Draggable
                          key={task.uuid}
                          draggableId={task.uuid}
                          index={index}
                          isDragDisabled={!canEdit}
                        >
                          {(provided, snapshot) => (
                            <div
                              ref={provided.innerRef}
                              {...provided.draggableProps}
                              {...provided.dragHandleProps}
                              onClick={() => {
                                if (!snapshot.isDragging) {
                                  onTaskSelect(task.uuid);
                                }
                              }}
                              style={provided.draggableProps.style}
                            >
                              <motion.div
                                className="relative"
                                layoutId={isDragging ? undefined : `task-card-${task.uuid}`}
                                transition={ANIM.spring}
                              >
                                {workerCounts[task.uuid] > 0 && (
                                  <div className="absolute -top-3 -right-3 z-10 flex h-11 w-11 items-center justify-center rounded-full border-2 border-green-400 bg-card shadow-sm">
                                    <img src="/typing-animation.gif" alt="" className="h-8 w-8" />
                                  </div>
                                )}
                              <PresenceIndicator entityType="task" entityUuid={task.uuid}>
                              <Card
                                className={`cursor-pointer p-4 transition-all ${
                                  blocked
                                    ? "border-dashed border-[#D1D1D1] dark:border-[#3a3a40] opacity-60"
                                    : "border-border hover:border-primary"
                                } bg-card hover:shadow-sm ${
                                  snapshot.isDragging
                                    ? "shadow-lg rotate-2"
                                    : ""
                                }`}
                              >
                                <div className="mb-2 flex items-start justify-between gap-1.5">
                                  <div className="flex flex-wrap items-center gap-1">
                                    <Badge
                                      className={
                                        statusColors[task.status] || ""
                                      }
                                    >
                                      {t(`status.${statusI18nKeys[task.status] || task.status}`)}
                                    </Badge>
                                    {task.workflowAutomation?.pausedAt && (
                                      <Badge
                                        variant="secondary"
                                        className="h-5 gap-1 bg-amber-50 px-1.5 text-[10px] text-amber-800 dark:bg-[#332a12] dark:text-[#E0B44E]"
                                      >
                                        <PauseCircle className="h-3 w-3" />
                                        {t("workflowBoard.automationPausedBadge")}
                                      </Badge>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    {task.storyPoints && (
                                    <span className="flex items-center gap-1 rounded bg-[#FFF3E0] dark:bg-[#3a2a12] px-2 py-0.5 text-xs font-medium text-[#E65100] dark:text-[#F0A050]">
                                      <svg
                                        xmlns="http://www.w3.org/2000/svg"
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="2"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                        className="h-3 w-3"
                                      >
                                        <circle cx="12" cy="12" r="10" />
                                        <polyline points="12 6 12 12 16 14" />
                                      </svg>
                                      {task.storyPoints}h
                                    </span>
                                    )}
                                  </div>
                                </div>
                                <h4 className="mb-1 font-medium text-foreground">
                                  {task.title}
                                </h4>
                                {task.description && (
                                  <p className="mb-2 line-clamp-2 text-sm text-muted-foreground">
                                    {task.description}
                                  </p>
                                )}

                                {/* Blocked banner */}
                                {blocked && (
                                  <div className="mb-2 flex items-center gap-1.5 rounded-md bg-[#FFF3E0] dark:bg-[#3a2a12] px-2 py-1">
                                    <Lock className="h-3 w-3 shrink-0 text-[#E65100] dark:text-[#F0A050]" />
                                    <span className="text-[9px] font-medium leading-tight text-[#E65100] dark:text-[#F0A050] line-clamp-1">
                                      {t("tasks.blockedBy", { tasks: blockerNames })}
                                    </span>
                                  </div>
                                )}

                                <div className="flex items-start justify-between gap-2 text-xs text-[#9A9A9A]">
                                  {task.assignee ? (
                                    <span className="flex min-w-0 flex-col gap-0.5">
                                      <span className="flex items-center gap-1">
                                        {isAgentAssignee(task.assignee) ? (
                                          <AgentAvatar
                                            name={task.assignee.name}
                                            size={16}
                                            className="shrink-0 rounded-full"
                                          />
                                        ) : (
                                          <UserAvatar userUuid={task.assignee.uuid} name={task.assignee.name} avatarSeed={task.assignee.avatarSeed} size={16} decorative />
                                        )}
                                        <span className="truncate">{task.assignee.name}</span>
                                      </span>
                                      {/* Pinned (host, cwd) place for an agent_instance assignee. */}
                                      {task.assignee.type === "agent_instance" && task.assignee.instance && (
                                        <AssigneeInstanceLine
                                          cwd={task.assignee.instance.cwd}
                                          host={task.assignee.instance.host}
                                          showHost={false}
                                          className="pl-4"
                                        />
                                      )}
                                    </span>
                                  ) : task.status === "open" && canEdit ? (
                                    <span className="text-primary">
                                      {t("common.assign")}
                                    </span>
                                  ) : (
                                    <span>{t("common.unassigned")}</span>
                                  )}
                                  <span className="flex items-center gap-1">
                                    {workerCounts[task.uuid] > 0 && (
                                      <Badge variant="outline" className="h-4 gap-1 border-green-300 dark:border-[#2a4a34] px-1.5 text-[10px] text-green-700 dark:text-[#6FD19A]">
                                        <span className="inline-block h-1.5 w-1.5 rounded-full bg-green-500" />
                                        {t("sessions.workerCount", { count: workerCounts[task.uuid] })}
                                      </Badge>
                                    )}
                                    {task.acceptanceSummary && task.acceptanceSummary.total > 0 && (() => {
                                      const s = task.acceptanceSummary;
                                      const isVerifyCol = task.status === "to_verify";
                                      const allPassed = s.requiredPassed === s.required && s.required > 0;
                                      const hasFailed = s.requiredFailed > 0;
                                      let badgeClass = "bg-secondary text-muted-foreground";
                                      if (isVerifyCol) {
                                        badgeClass = allPassed
                                          ? "bg-green-50 text-green-700 dark:bg-[#14281a] dark:text-[#6FD19A]"
                                          : hasFailed
                                            ? "bg-red-50 text-[#C4574C] dark:bg-[#331619] dark:text-[#F0897E]"
                                            : "bg-amber-50 text-[#D97706] dark:bg-[#332a12] dark:text-[#E0B44E]";
                                      }
                                      return (
                                        <Badge className={`h-4 gap-1 border-0 px-1.5 text-[9px] ${badgeClass}`}>
                                          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-2.5 w-2.5"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/></svg>
                                          {s.passed}/{s.total}
                                        </Badge>
                                      );
                                    })()}
                                  </span>
                                </div>
                              </Card>
                              </PresenceIndicator>
                              </motion.div>
                            </div>
                          )}
                        </Draggable>
                      );
                      })
                    )}
                    {provided.placeholder}
                  </div>
                )}
              </Droppable>
            </div>
          );
        })}
      </div>
      </LayoutGroup>
    </DragDropContext>

    {/* Task Detail Panel - View/Edit */}
    {selectedTask && (
      <TaskDetailPanel
        task={selectedTask}
        projectUuid={projectUuid}
        currentUserUuid={currentUserUuid}
        workflow={workflow}
        bindingSummaries={bindingSummaries}
        onWorkflowUpdated={() => {
          refetchTasks();
          refetchWorkflow();
        }}
        onClose={onPanelClose}
      />
    )}

    {/* Force Move Dialog */}
    <Dialog open={forceDialogOpen} onOpenChange={(open) => { if (!open) handleForceMoveCancel(); }}>
      <DialogContent className="max-w-md rounded-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <TriangleAlert className="h-5 w-5 text-[#E65100] dark:text-[#F0A050]" />
            {t("tasks.dependencyBlocked")}
          </DialogTitle>
          <DialogDescription>
            {t("tasks.dependencyBlockedDescription")}
          </DialogDescription>
        </DialogHeader>

        <div className="rounded-lg bg-background p-3">
          <p className="mb-2 text-xs font-medium text-muted-foreground">
            {t("tasks.blockerList")}
          </p>
          <div className="space-y-2">
            {forceDialogBlockers.map((blocker) => (
              <div
                key={blocker.uuid}
                className="flex items-center justify-between rounded-lg border border-border bg-card p-3"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">
                    {blocker.title}
                  </p>
                  <div className="mt-1 flex items-center gap-2">
                    {blocker.assignee && (
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        {isAgentAssignee(blocker.assignee) && (
                          <AgentAvatar
                            name={blocker.assignee.name}
                            size={16}
                            className="shrink-0 rounded-full"
                          />
                        )}
                        {blocker.assignee.name}
                      </span>
                    )}
                    {blocker.sessionCheckin && (
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        <Monitor className="h-3 w-3" />
                        {blocker.sessionCheckin.sessionName}
                      </span>
                    )}
                  </div>
                </div>
                <Badge
                  className={`shrink-0 ${blockerStatusColors[blocker.status] || "bg-[#F5F5F5] dark:bg-[#1e1e20] text-muted-foreground"}`}
                >
                  {t(`status.${statusI18nKeys[blocker.status] || blocker.status}`)}
                </Badge>
              </div>
            ))}
          </div>
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={handleForceMoveCancel}>
            {t("common.cancel")}
          </Button>
          <Button
            className="bg-[#E65100] hover:bg-[#BF4400] text-white"
            onClick={handleForceMove}
            disabled={forceMoving}
          >
            {forceMoving ? t("common.processing") : t("tasks.forceMove")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    {/* Acceptance Criteria Gate Dialog */}
    <Dialog open={gateDialogOpen} onOpenChange={setGateDialogOpen}>
      <DialogContent className="max-w-[520px] rounded-2xl p-0 gap-0">
        <DialogHeader className="px-6 pt-6 pb-4">
          <DialogTitle className="flex items-center gap-2.5">
            <TriangleAlert className="h-5 w-5 text-[#C4574C] dark:text-[#F0897E]" />
            {t("acceptanceCriteria.title")}
          </DialogTitle>
          <DialogDescription className="text-[13px] leading-relaxed text-muted-foreground">
            {t("acceptanceCriteria.gateBlocked", { count: gateDialogCriteria.filter(c => c.required && c.status !== "passed").length })}
          </DialogDescription>
        </DialogHeader>

        <div className="px-6 pb-4 space-y-3">
          <p className="text-[11px] font-semibold text-[#9A9A9A] uppercase tracking-wide">
            {t("acceptanceCriteria.title")}
          </p>
          {gateDialogCriteria.map((criterion) => (
            <div
              key={criterion.uuid}
              className={`rounded-lg border p-3 space-y-2 ${
                criterion.status === "failed"
                  ? "border-red-200 dark:border-[#5a2a2e] bg-card"
                  : "border-border bg-card"
              }`}
            >
              <div className="flex items-center gap-2">
                <div className={`h-2 w-2 rounded-full shrink-0 ${
                  criterion.status === "failed" ? "bg-[#C4574C]" : "bg-[#F59E0B]"
                }`} />
                <span className="text-xs font-semibold text-foreground">{criterion.description}</span>
              </div>
              <div className="flex items-center gap-2 pl-4">
                <Badge className={`text-[10px] border-0 ${
                  criterion.status === "failed"
                    ? "bg-red-50 text-[#C4574C] dark:bg-[#331619] dark:text-[#F0897E]"
                    : "bg-amber-50 text-[#D97706] dark:bg-[#332a12] dark:text-[#E0B44E]"
                }`}>
                  {t(`acceptanceCriteria.status.${criterion.status}`)}
                </Badge>
                <Badge className="text-[10px] border-0 bg-background text-muted-foreground">
                  {criterion.required ? t("acceptanceCriteria.required") : t("acceptanceCriteria.optional")}
                </Badge>
                {!criterion.evidence && (
                  <span className="text-[10px] italic text-muted-foreground">
                    {t("acceptanceCriteria.noEvidence")}
                  </span>
                )}
              </div>
              {criterion.evidence && (
                <div className="rounded-md bg-red-50 dark:bg-[#331619] p-2 ml-4">
                  <span className="text-[10px] font-medium text-muted-foreground">{t("acceptanceCriteria.verifyEvidence")}</span>
                  <p className="text-[11px] text-foreground mt-0.5">{criterion.evidence}</p>
                </div>
              )}
            </div>
          ))}
        </div>

        <DialogFooter className="border-t border-[#E5E2DC] dark:border-[#2a2a2e] px-6 py-4">
          <Button className="rounded-lg bg-[#C4574C] hover:bg-[#A3433A] text-white" onClick={() => setGateDialogOpen(false)}>
            {t("acceptanceCriteria.dismiss")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    </>
  );
}
