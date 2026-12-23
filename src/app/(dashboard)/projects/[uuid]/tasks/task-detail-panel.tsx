"use client";

import { useState, useEffect, useMemo, type ReactNode } from "react";
import { useRouter } from "@/hooks/use-progress-router";
import { useTranslations } from "next-intl";
import { X, Pencil, CheckCircle, Play, Eye, User, Send, FileText, Loader2, Check, Trash2, GitBranch, Plus, ArrowLeft, ArrowRight, Activity as ActivityIcon, CircleCheck, Timer, CircleX, AlertTriangle, Lightbulb, ChevronRight, PauseCircle, PlayCircle, Bot } from "lucide-react";
import { toast } from "sonner";
import { getProjectWorkflowAction, resumeWorkflowAutomationAction } from "./actions";
import {
  getWorkflowStatusDisplayLabel,
  resolveTaskColumnStatusUuid,
  statusSwatchStyle,
  type EffectiveWorkflowSnapshot,
  type WorkflowBindingSummary,
} from "@/lib/workflow-client";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { UserIdentityAvatar as UserAvatar } from "@/components/user-identity-avatar";
import { AgentAvatar } from "@/components/ui/agent-avatar";
import { AssigneeInstanceLine } from "@/components/agent-presence";
import { isAssignedToActor, isAgentAssignee } from "@/lib/assignee-identity";
import { updateTaskStatusAction, createTaskAction, updateTaskFieldsAction, deleteTaskAction, getTaskIdeaOptionsAction } from "./[taskUuid]/actions";
import { markCriteriaAction, selfCheckCriteriaAction, resetCriterionAction } from "./[taskUuid]/criteria-actions";
import { UnifiedComments } from "@/components/unified-comments";
import { ReferencesSection } from "@/components/references-section";
import { getTaskActivitiesAction } from "./[taskUuid]/activity-actions";
import type { ActivityResponse } from "@/services/activity.service";
import {
  getTaskSourceAction,
  getTaskIdeaSourceAction,
  type ProposalSource,
  type IdeaSource,
} from "./[taskUuid]/source-actions";
import { MarkdownContent } from "@/components/markdown-content";
import { ContentWithMentions } from "@/components/mention-renderer";
import {
  AcceptanceCriteriaEditor,
  acCriteriaChanged,
  type AcceptanceCriteriaItemDraft,
} from "@/components/acceptance-criteria-editor";
import { AssignTaskModal } from "./assign-task-modal";
import {
  getTaskDependenciesAction,
  addTaskDependencyAction,
  removeTaskDependencyAction,
  getProjectTasksForDependencyAction,
} from "./[taskUuid]/dependency-actions";
import { getTaskSessionsAction } from "./session-actions";
import type { TaskSessionInfo } from "@/services/session.service";
import { formatDateTime } from "@/lib/format-date";
import { useRealtimeEntityEvent } from "@/contexts/realtime-context";
import { useCanEditProject } from "@/contexts/project-access-context";
import { motion } from "framer-motion";
import { fadeIn } from "@/lib/animation";
import { PANEL_WIDTH_PX } from "@/app/(dashboard)/projects/[uuid]/dashboard/utils";

interface DependencyTask {
  uuid: string;
  title: string;
  status: string;
}

interface AcceptanceCriterionItem {
  uuid: string;
  description: string;
  required: boolean;
  devStatus: string;
  devEvidence: string | null;
  status: string;
  evidence: string | null;
  sortOrder: number;
}

interface AcceptanceSummaryData {
  total: number;
  required: number;
  passed: number;
  failed: number;
  pending: number;
  requiredPassed: number;
  requiredFailed: number;
  requiredPending: number;
}

interface Task {
  uuid: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  storyPoints: number | null;
  acceptanceCriteria?: string | null;
  acceptanceCriteriaItems?: AcceptanceCriterionItem[];
  acceptanceStatus?: string;
  acceptanceSummary?: AcceptanceSummaryData;
  proposalUuid: string | null;
  // Direct Idea link for Quick Tasks (Task.ideaUuid); null for proposal tasks.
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
    // Present only when type === "agent_instance": the pinned (host, cwd) place +
    // owning agent uuid (for rendering the instance and the ownership check).
    instance?: { agentUuid: string; host: string; cwd: string | null };
  } | null;
  dependsOn?: DependencyTask[];
  dependedBy?: DependencyTask[];
}

interface TaskDetailPanelProps {
  task: Task | null;
  projectUuid: string;
  currentUserUuid: string;
  workflow?: EffectiveWorkflowSnapshot;
  bindingSummaries?: Record<string, WorkflowBindingSummary>;
  onWorkflowUpdated?: () => void;
  mode?: "overlay" | "sidebyside";
  onClose: () => void;
  onCreated?: () => void;
  onDependencyChange?: () => void;
  onBack?: () => void;
}

// Status color configuration
const statusColors: Record<string, string> = {
  open: "bg-[#FFF3E0] dark:bg-[#3a2a12] text-[#E65100] dark:text-[#F0A050]",
  assigned: "bg-[#E3F2FD] dark:bg-[#13253a] text-[#1976D2] dark:text-[#5AA9F0]",
  in_progress: "bg-[#E8F5E9] dark:bg-[#14281a] text-[#5A9E6F] dark:text-[#6FD19A]",
  to_verify: "bg-[#F3E5F5] dark:bg-[#281630] text-[#7B1FA2] dark:text-[#C98FE0]",
  done: "bg-[#E0F2F1] dark:bg-[#12292a] text-[#00796B] dark:text-[#4FD1C0]",
  closed: "bg-[#F5F5F5] dark:bg-[#1e1e20] text-muted-foreground",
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

// Priority color configuration
const priorityColors: Record<string, string> = {
  low: "bg-[#F5F5F5] dark:bg-[#1e1e20] text-muted-foreground",
  medium: "bg-[#FFF3E0] dark:bg-[#3a2a12] text-[#E65100] dark:text-[#F0A050]",
  high: "bg-[#FEE2E2] dark:bg-[#331619] text-[#D32F2F] dark:text-[#F08078]",
  critical: "bg-[#FFCDD2] dark:bg-[#3a181c] text-[#B71C1C] dark:text-[#F08078]",
};

// Priority to i18n key mapping
const priorityI18nKeys: Record<string, string> = {
  low: "lowPriority",
  medium: "mediumPriority",
  high: "highPriority",
  critical: "criticalPriority",
};

// Radix Select items cannot use "" as a value — sentinel for "no linked idea".
const NO_IDEA_VALUE = "__none__";

// Format relative time
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function formatRelativeTime(dateString: string, t: any): string {
  const date = new Date(dateString);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (diffMins < 1) return t("time.justNow");
  if (diffMins < 60) return t("time.minutesAgo", { minutes: diffMins });
  if (diffHours < 24) return t("time.hoursAgo", { hours: diffHours });
  if (diffDays < 7) return t("time.daysAgo", { days: diffDays });
  return formatDateTime(date);
}

// Activity dot color
function getActivityDotColor(action: string): string {
  switch (action) {
    case "task_created":
      return "bg-primary";
    case "task_assigned":
    case "task_claimed":
      return "bg-[#1976D2]";
    case "task_started":
      return "bg-[#5A9E6F]";
    case "task_submitted":
      return "bg-[#7B1FA2]";
    case "task_completed":
    case "task_verified":
      return "bg-[#00796B]";
    case "task_released":
      return "bg-[#E65100]";
    default:
      return "bg-muted-foreground";
  }
}

// Format Activity message
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function formatActivityMessage(activity: ActivityResponse, t: any): string {
  const actorDisplay = activity.sessionName
    ? `${activity.actorName} / ${activity.sessionName}`
    : activity.actorName;
  const { action } = activity;
  const actorName = actorDisplay;

  switch (action) {
    case "task_created":
      return t("activity.taskCreated", { actor: actorName });
    case "task_assigned":
      return t("activity.taskAssigned", { actor: actorName });
    case "task_claimed":
      return t("activity.taskClaimed", { actor: actorName });
    case "task_started":
      return t("activity.taskStarted", { actor: actorName });
    case "task_submitted":
      return t("activity.taskSubmitted", { actor: actorName });
    case "task_completed":
    case "task_verified":
      return t("activity.taskCompleted", { actor: actorName });
    case "task_released":
      return t("activity.taskReleased", { actor: actorName });
    case "task_status_changed":
      return t("activity.taskStatusChanged", { actor: actorName });
    default:
      return `${actorName}: ${action}`;
  }
}

/**
 * Collapsible shell for a task-detail section. / Khung thu gọn cho một vùng trong chi tiết task.
 *
 * Renders a full-width trigger row (chevron + uppercase label) and mounts its
 * children only while expanded. Collapse state is local and intentionally not
 * persisted. / Hiển thị hàng trigger toàn chiều rộng (chevron + nhãn in hoa) và
 * chỉ mount nội dung khi mở rộng. Trạng thái thu gọn là cục bộ, cố ý không lưu lại.
 *
 * @param props - Section configuration. / Cấu hình của vùng.
 * @param props.title - Visible bilingual section label. / Nhãn vùng hiển thị theo ngôn ngữ.
 * @param props.defaultOpen - Whether the section starts expanded. / Vùng có mở sẵn không.
 * @param props.headerAccessory - Optional right-aligned header content (e.g. a badge). / Nội dung tùy chọn căn phải ở header (ví dụ badge).
 * @param props.children - Section body rendered only when expanded. / Nội dung vùng, chỉ render khi mở rộng.
 * @returns The collapsible section element. / Phần tử vùng có thể thu gọn.
 */
function TaskDetailCollapsible({
  title,
  defaultOpen = false,
  headerAccessory,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  headerAccessory?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="mt-5">
      <CollapsibleTrigger className="group flex w-full cursor-pointer items-center justify-between gap-2 rounded-md py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
        <span className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground transition-colors group-hover:text-foreground">
          <ChevronRight
            className={`h-3.5 w-3.5 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
            aria-hidden="true"
          />
          {title}
        </span>
        {headerAccessory}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-2">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * Combined Activity/Comments block body. / Nội dung block gộp Activity/Comments.
 *
 * Uses controlled tabs so the default tab is always Comments when a task is
 * opened, while keeping both panels mounted to preserve comment drafts and
 * avoid refetching when switching tabs. / Dùng tabs có điều khiển để tab mặc
 * định luôn là Comments khi mở task, đồng thời giữ cả hai panel được mount để
 * không mất bản nháp bình luận và không refetch khi chuyển tab.
 *
 * @param props - Block data and identity. / Dữ liệu và định danh của block.
 * @param props.taskUuid - Task identifier for comments. / UUID task cho phần bình luận.
 * @param props.currentUserUuid - Current user identifier for comment ownership. / UUID người dùng hiện tại để xác định quyền sở hữu bình luận.
 * @param props.activities - Activity timeline entries. / Danh sách hoạt động.
 * @param props.isLoadingActivities - Whether the activity request is in flight. / Có đang tải hoạt động không.
 * @returns The tabs element containing Comments and Activity panels. / Phần tử tabs chứa panel Comments và Activity.
 */
function TaskActivityCommentsTabs({
  taskUuid,
  currentUserUuid,
  activities,
  isLoadingActivities,
}: {
  taskUuid: string;
  currentUserUuid: string;
  activities: ActivityResponse[];
  isLoadingActivities: boolean;
}) {
  const t = useTranslations();
  const [activeTab, setActiveTab] = useState<"comments" | "activity">("comments");

  return (
    <Tabs
      value={activeTab}
      onValueChange={(value) => setActiveTab(value as "comments" | "activity")}
    >
      <TabsList>
        <TabsTrigger value="comments">{t("comments.title")}</TabsTrigger>
        <TabsTrigger value="activity">{t("common.activity")}</TabsTrigger>
      </TabsList>
      <TabsContent
        value="comments"
        forceMount
        hidden={activeTab !== "comments"}
      >
        <UnifiedComments
          targetType="task"
          targetUuid={taskUuid}
          currentUserUuid={currentUserUuid}
          compact
        />
      </TabsContent>
      <TabsContent
        value="activity"
        forceMount
        hidden={activeTab !== "activity"}
        className="mt-1"
      >
        <div className="space-y-3">
          {isLoadingActivities ? (
            <div className="flex items-center justify-center py-4">
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            </div>
          ) : activities.length === 0 ? (
            <p className="text-sm text-muted-foreground italic">{t("common.noActivity")}</p>
          ) : (
            activities.map((activity) => (
              <div key={activity.uuid} className="flex items-start gap-2.5">
                <div className="flex h-5 w-5 items-center justify-center rounded-full bg-secondary">
                  <div className={`h-2 w-2 rounded-full ${getActivityDotColor(activity.action)}`} />
                </div>
                <div className="flex-1">
                  <p className="text-xs text-foreground">
                    {formatActivityMessage(activity, t)}
                  </p>
                  <p className="text-[10px] text-muted-foreground">{formatRelativeTime(activity.createdAt, t)}</p>
                </div>
              </div>
            ))
          )}
        </div>
      </TabsContent>
    </Tabs>
  );
}

/**
 * Resolve the icon for an acceptance-criterion status. / Chọn icon cho trạng thái tiêu chí chấp nhận.
 *
 * @param status - Criterion status (`passed`, `failed`, or pending). / Trạng thái tiêu chí (`passed`, `failed`, hoặc chờ).
 * @returns The matching status icon element. / Phần tử icon tương ứng với trạng thái.
 */
function criterionStatusIcon(status: string): ReactNode {
  if (status === "passed") return <CircleCheck className="h-4 w-4 text-green-600 dark:text-[#6FD19A]" />;
  if (status === "failed") return <CircleX className="h-4 w-4 text-red-600 dark:text-[#F08078]" />;
  return <Timer className="h-4 w-4 text-yellow-600 dark:text-[#E0B44E]" />;
}

/**
 * Resolve the theme-aware badge color classes for an acceptance-criterion status. / Chọn class màu badge theo theme cho trạng thái tiêu chí.
 *
 * @param status - Criterion status (`passed`, `failed`, or pending). / Trạng thái tiêu chí (`passed`, `failed`, hoặc chờ).
 * @returns Tailwind classes for both light and dark themes. / Class Tailwind dùng cho cả light và dark theme.
 */
function criterionStatusColor(status: string): string {
  if (status === "passed") return "bg-green-50 text-green-700 dark:bg-[#14281a] dark:text-[#6FD19A]";
  if (status === "failed") return "bg-red-50 text-red-700 dark:bg-[#331619] dark:text-[#F08078]";
  return "bg-yellow-50 text-yellow-700 dark:bg-[#332a12] dark:text-[#E0B44E]";
}

export function TaskDetailPanel({
  task,
  projectUuid,
  currentUserUuid,
  workflow: propWorkflow,
  bindingSummaries: propBindingSummaries,
  onWorkflowUpdated,
  mode = "overlay",
  onClose,
  onCreated,
  onDependencyChange,
  onBack,
}: TaskDetailPanelProps) {
  const t = useTranslations();
  const router = useRouter();
  // Project Viewers are read-only: hide edit / status / assign / delete /
  // dependency / criteria-marking affordances (server rejects them anyway).
  const canEdit = useCanEditProject();

  // Track whether the initial slide-in animation has completed
  const [hasAnimated, setHasAnimated] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setHasAnimated(true), 300);
    return () => clearTimeout(timer);
  }, []);

  const [isLoading, setIsLoading] = useState(false);
  const [activities, setActivities] = useState<ActivityResponse[]>([]);
  const [isLoadingActivities, setIsLoadingActivities] = useState(true);
  const [source, setSource] = useState<ProposalSource | null>(null);
  const [ideaSource, setIdeaSource] = useState<IdeaSource | null>(null);
  const [showAssignModal, setShowAssignModal] = useState(false);

  // Dependency state
  const [dependsOn, setDependsOn] = useState<DependencyTask[]>([]);
  const [dependedBy, setDependedBy] = useState<DependencyTask[]>([]);
  const [isLoadingDeps, setIsLoadingDeps] = useState(false);
  const [allProjectTasks, setAllProjectTasks] = useState<DependencyTask[]>([]);
  const [depError, setDepError] = useState<string | null>(null);

  // Active workers (sessions)
  const [activeWorkers, setActiveWorkers] = useState<TaskSessionInfo[]>([]);

  // Pending dependencies for create mode (stored locally until task is created)
  const [pendingDeps, setPendingDeps] = useState<DependencyTask[]>([]);

  // Edit / Create mode state
  const isCreateMode = task === null;
  const [isEditing, setIsEditing] = useState(isCreateMode);
  const [editTitle, setEditTitle] = useState(task?.title || "");
  const [editDescription, setEditDescription] = useState(task?.description || "");
  const [editPriority, setEditPriority] = useState(task?.priority || "medium");
  const [editStoryPoints, setEditStoryPoints] = useState<string>(
    task?.storyPoints != null ? String(task.storyPoints) : ""
  );
  const [editCriteriaItems, setEditCriteriaItems] = useState<AcceptanceCriteriaItemDraft[]>(
    (task?.acceptanceCriteriaItems ?? []).map((item) => ({
      description: item.description,
      required: item.required ?? true,
    }))
  );
  // Direct Idea link (Quick Tasks only): "" = no link.
  const [editIdeaUuid, setEditIdeaUuid] = useState<string>(task?.ideaUuid ?? "");
  const [ideaOptions, setIdeaOptions] = useState<{ uuid: string; title: string }[]>([]);
  const [ideaOptionsLoaded, setIdeaOptionsLoaded] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [fetchedWorkflow, setFetchedWorkflow] = useState<{
    workflow: EffectiveWorkflowSnapshot;
    bindingSummaries: Record<string, WorkflowBindingSummary>;
  } | null>(null);
  const [resumingAutomation, setResumingAutomation] = useState(false);
  const [automationResumedLocally, setAutomationResumedLocally] = useState(false);

  const effectiveWorkflow = propWorkflow ?? fetchedWorkflow?.workflow ?? null;
  const effectiveBindingSummaries = propBindingSummaries ?? fetchedWorkflow?.bindingSummaries ?? {};

  useEffect(() => {
    setAutomationResumedLocally(false);
  }, [task?.uuid, task?.workflowAutomation?.pausedAt]);

  useEffect(() => {
    if (propWorkflow || !task) return;
    let cancelled = false;
    getProjectWorkflowAction(projectUuid)
      .then((res) => {
        if (!cancelled && res.success) {
          setFetchedWorkflow(res.data);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [propWorkflow, projectUuid, task]);

  const currentWorkflowStatus = useMemo(() => {
    if (!task || !effectiveWorkflow) return null;
    const active = effectiveWorkflow.statuses.filter((s) => !s.archivedAt);
    const resolvedUuid = resolveTaskColumnStatusUuid(task, active);
    return active.find((s) => s.uuid === resolvedUuid) ?? null;
  }, [task, effectiveWorkflow]);

  const currentBindingSummary = currentWorkflowStatus
    ? effectiveBindingSummaries[currentWorkflowStatus.uuid] ?? null
    : null;

  const workflowHistory = useMemo(() => {
    const workflowActions = new Set([
      "workflow_transitioned",
      "workflow_transition_rejected",
      "workflow_status_entered",
      "workflow_automation_paused",
      "workflow_final_completion_auto",
    ]);
    return activities.filter((a) => workflowActions.has(a.action)).slice(0, 6);
  }, [activities]);

  const handleResumeAutomation = async () => {
    if (!task) return;
    setResumingAutomation(true);
    try {
      const res = await resumeWorkflowAutomationAction(task.uuid, projectUuid);
      if (res.success) {
        setAutomationResumedLocally(true);
        toast.success(t("taskWorkflow.automationResumed"));
        onWorkflowUpdated?.();
        router.refresh();
      } else {
        toast.error(res.error || t("taskWorkflow.resumeFailed"));
      }
    } finally {
      setResumingAutomation(false);
    }
  };

  // Ownership check fixed (add-agent-instance-addressing): compare BOTH type AND
  // uuid, not uuid alone. This panel is user-facing, so the current actor is the
  // viewing USER; an `agent_instance` assignment (whose `uuid` is an instance
  // uuid, never a user uuid) is correctly NOT "mine" here — only a `user`
  // assignment matching this user is. The shared helper also covers the agent
  // viewer (treats agent_instance as mine when the instance's agent is the actor)
  // for any future agent-facing reuse, keyed off the assignee's owning agentUuid.
  const isAssignedToMe = isAssignedToActor(task?.assignee ?? null, {
    type: "user",
    uuid: currentUserUuid,
  });
  const canStart = isAssignedToMe && task?.status === "assigned";
  const canMarkToVerify = isAssignedToMe && task?.status === "in_progress";
  const canMarkDone = task?.status === "to_verify";

  // Load comments, activities, and source
  useEffect(() => {
    if (!task) return;

    async function loadActivities() {
      setIsLoadingActivities(true);
      const result = await getTaskActivitiesAction(task!.uuid);
      setActivities(result.activities);
      setIsLoadingActivities(false);
    }
    async function loadSource() {
      if (task!.proposalUuid) {
        const result = await getTaskSourceAction(task!.proposalUuid);
        setSource(result);
      } else {
        setSource(null);
      }
    }
    async function loadIdeaSource() {
      if (task!.ideaUuid && !task!.proposalUuid) {
        const result = await getTaskIdeaSourceAction(task!.ideaUuid);
        setIdeaSource(result);
      } else {
        setIdeaSource(null);
      }
    }
    async function loadDependencies() {
      setIsLoadingDeps(true);
      const [depsResult, projectTasksResult] = await Promise.all([
        getTaskDependenciesAction(task!.uuid),
        getProjectTasksForDependencyAction(projectUuid),
      ]);
      setDependsOn(depsResult.dependsOn);
      setDependedBy(depsResult.dependedBy);
      setAllProjectTasks(projectTasksResult.tasks);
      setIsLoadingDeps(false);
    }
    async function loadActiveWorkers() {
      const result = await getTaskSessionsAction(task!.uuid);
      if (result.success && result.data) {
        setActiveWorkers(result.data);
      }
    }
    loadActivities();
    loadSource();
    loadIdeaSource();
    loadDependencies();
    loadActiveWorkers();
  }, [task?.uuid, task?.proposalUuid, task?.ideaUuid, projectUuid]);

  // The Idea link is offered only for Quick Tasks (create mode, or a task with
  // no proposal) — proposal tasks reach their Idea through the proposal.
  const canLinkIdea = isCreateMode || !task?.proposalUuid;

  // Load the project's linkable (non-theme) ideas the first time the form opens.
  useEffect(() => {
    if (!isEditing || !canLinkIdea || ideaOptionsLoaded) return;
    let cancelled = false;
    getTaskIdeaOptionsAction(projectUuid).then((result) => {
      if (cancelled) return;
      setIdeaOptions(result.data);
      setIdeaOptionsLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [isEditing, canLinkIdea, ideaOptionsLoaded, projectUuid]);

  // Load project tasks for dependency picker in create mode
  useEffect(() => {
    if (!isCreateMode) return;
    async function loadProjectTasks() {
      const result = await getProjectTasksForDependencyAction(projectUuid);
      setAllProjectTasks(result.tasks);
    }
    loadProjectTasks();
  }, [isCreateMode, projectUuid]);

  // Reset edit state when task changes
  useEffect(() => {
    if (task) {
      setIsEditing(false);
      setEditTitle(task.title);
      setEditDescription(task.description || "");
      setEditPriority(task.priority);
      setEditStoryPoints(task.storyPoints != null ? String(task.storyPoints) : "");
      setEditCriteriaItems(
        (task.acceptanceCriteriaItems ?? []).map((item) => ({
          description: item.description,
          required: item.required ?? true,
        }))
      );
      setEditIdeaUuid(task.ideaUuid ?? "");
      setEditError(null);
    }
  }, [task?.ideaUuid, task?.uuid, task?.title, task?.description, task?.priority, task?.storyPoints, task?.acceptanceCriteriaItems]);

  const handleStatusChange = async (newStatus: string) => {
    if (!task) return;
    setIsLoading(true);
    const result = await updateTaskStatusAction(task.uuid, newStatus);
    setIsLoading(false);
    if (result.success) {
      onClose();
      router.refresh();
    }
  };

  const handleStartEdit = () => {
    if (!task) return;
    setEditTitle(task.title);
    setEditDescription(task.description || "");
    setEditPriority(task.priority);
    setEditStoryPoints(task.storyPoints != null ? String(task.storyPoints) : "");
    setEditCriteriaItems(
      (task.acceptanceCriteriaItems ?? []).map((item) => ({
        description: item.description,
        required: item.required ?? true,
      }))
    );
    setEditIdeaUuid(task.ideaUuid ?? "");
    setEditError(null);
    setIsEditing(true);
  };

  const handleCancelEdit = () => {
    if (isCreateMode) {
      onClose();
      return;
    }
    setIsEditing(false);
    if (task) {
      setEditTitle(task.title);
      setEditDescription(task.description || "");
      setEditPriority(task.priority);
      setEditStoryPoints(task.storyPoints != null ? String(task.storyPoints) : "");
      setEditCriteriaItems(
        (task.acceptanceCriteriaItems ?? []).map((item) => ({
          description: item.description,
          required: item.required ?? true,
        }))
      );
      setEditIdeaUuid(task.ideaUuid ?? "");
    }
    setEditError(null);
  };

  const handleSaveEdit = async () => {
    if (!editTitle.trim()) {
      setEditError(t("tasks.titleRequired"));
      return;
    }

    setIsSaving(true);
    setEditError(null);

    const storyPointsValue = editStoryPoints.trim() ? parseFloat(editStoryPoints) : null;

    if (isCreateMode) {
      const result = await createTaskAction({
        projectUuid,
        title: editTitle.trim(),
        description: editDescription.trim() || undefined,
        priority: editPriority,
        storyPoints: storyPointsValue,
        acceptanceCriteria: null,
        ideaUuid: editIdeaUuid || null,
      });

      setIsSaving(false);

      if (result.success) {
        // Add pending dependencies after task creation
        if (pendingDeps.length > 0 && result.taskUuid) {
          await Promise.all(
            pendingDeps.map((dep) => addTaskDependencyAction(result.taskUuid!, dep.uuid))
          );
          onDependencyChange?.();
        }
        onCreated?.();
        onClose();
        router.refresh();
      } else {
        setEditError(result.error || t("tasks.createFailed"));
      }
    } else {
      // Compute change-detection on structured AC: only send the new items
      // when they actually differ from the task's current items, so unchanged
      // saves preserve dev/admin verification marks. Filter blank rows first
      // because the editor allows in-progress empty inputs.
      const originalItems: AcceptanceCriteriaItemDraft[] = (task!.acceptanceCriteriaItems ?? []).map(
        (item) => ({ description: item.description, required: item.required ?? true })
      );
      const filteredEdited = editCriteriaItems.filter(
        (item) => item.description.trim().length > 0
      );
      const acChanged = acCriteriaChanged(originalItems, filteredEdited);

      // Empty-set guard: if the user wiped all AC, surface the existing
      // required-AC validation message inline rather than letting the server
      // reject with a 500.
      if (acChanged && filteredEdited.length === 0) {
        setIsSaving(false);
        setEditError(t("acceptanceCriteria.atLeastOneRequired"));
        return;
      }

      // Only send the Idea link when it changed (null clears it); proposal
      // tasks never send it.
      const nextIdeaUuid = editIdeaUuid || null;
      const ideaChanged = canLinkIdea && nextIdeaUuid !== (task!.ideaUuid ?? null);

      const result = await updateTaskFieldsAction({
        taskUuid: task!.uuid,
        projectUuid,
        title: editTitle.trim(),
        description: editDescription.trim() || null,
        priority: editPriority,
        storyPoints: storyPointsValue,
        ...(ideaChanged ? { ideaUuid: nextIdeaUuid } : {}),
        ...(acChanged
          ? {
              acceptanceCriteriaItems: filteredEdited.map((item) => ({
                description: item.description.trim(),
                required: item.required,
              })),
            }
          : {}),
      });

      setIsSaving(false);

      if (result.success) {
        setIsEditing(false);
        router.refresh();
      } else {
        setEditError(result.error || t("tasks.updateFailed"));
      }
    }
  };

  const handleDelete = async () => {
    if (!task) return;
    setIsDeleting(true);
    const result = await deleteTaskAction(task.uuid, projectUuid);
    setIsDeleting(false);

    if (result.success) {
      onClose();
      router.refresh();
    }
  };

  const handleAddDependency = async (dependsOnUuid: string) => {
    if (!task) return;
    setDepError(null);
    const result = await addTaskDependencyAction(task.uuid, dependsOnUuid);
    if (result.success) {
      const addedTask = allProjectTasks.find(t => t.uuid === dependsOnUuid);
      if (addedTask) {
        setDependsOn(prev => [...prev, addedTask]);
      }
      onDependencyChange?.();
    } else {
      setDepError(result.error || t("tasks.failedToAddDep"));
    }
  };

  const handleRemoveDependency = async (dependsOnUuid: string) => {
    if (!task) return;
    setDepError(null);
    const result = await removeTaskDependencyAction(task.uuid, dependsOnUuid);
    if (result.success) {
      setDependsOn(prev => prev.filter(d => d.uuid !== dependsOnUuid));
      onDependencyChange?.();
    } else {
      setDepError(result.error || t("tasks.failedToRemoveDep"));
    }
  };

  const handleRemoveDependedBy = async (taskUuid: string) => {
    if (!task) return;
    setDepError(null);
    // Reverse: the other task depends on us, so remove from the other task's perspective
    const result = await removeTaskDependencyAction(taskUuid, task.uuid);
    if (result.success) {
      setDependedBy(prev => prev.filter(d => d.uuid !== taskUuid));
      onDependencyChange?.();
    } else {
      setDepError(result.error || t("tasks.failedToRemoveDep"));
    }
  };

  // Available tasks for dependency dropdown (filter out self and already-dependent tasks)
  const availableDepsForAdd = allProjectTasks.filter(
    t => t.uuid !== task?.uuid && !dependsOn.some(d => d.uuid === t.uuid)
  );

  // Available tasks for create mode dependency picker
  const availableDepsForCreate = allProjectTasks.filter(
    t => !pendingDeps.some(d => d.uuid === t.uuid)
  );

  // Acceptance Criteria renders as one collapsible block: structured items take
  // precedence, otherwise fall back to legacy markdown.
  const hasStructuredCriteria = (task?.acceptanceCriteriaItems?.length ?? 0) > 0;
  const hasAcceptanceCriteria = hasStructuredCriteria || Boolean(task?.acceptanceCriteria);

  // Render the edit/create form
  const renderEditForm = () => (
    <div className="space-y-5">
      {editError && (
        <div className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
          {editError}
        </div>
      )}

      <div className="space-y-2">
        <Label htmlFor="edit-title" className="text-[13px] font-medium text-foreground">
          {t("tasks.titleLabel")}
        </Label>
        <Input
          id="edit-title"
          value={editTitle}
          onChange={(e) => setEditTitle(e.target.value)}
          className="border-border text-sm focus-visible:ring-primary"
          autoFocus
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="edit-description" className="text-[13px] font-medium text-foreground">
          {t("tasks.descriptionLabel")}
        </Label>
        <Textarea
          id="edit-description"
          value={editDescription}
          onChange={(e) => setEditDescription(e.target.value)}
          rows={4}
          className="border-border text-sm resize-none focus-visible:ring-primary"
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="edit-priority" className="text-[13px] font-medium text-foreground">
          {t("tasks.priorityLabel")}
        </Label>
        <Select value={editPriority} onValueChange={setEditPriority}>
          <SelectTrigger className="border-border text-sm focus:ring-primary">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="low">{t("priority.low")}</SelectItem>
            <SelectItem value="medium">{t("priority.medium")}</SelectItem>
            <SelectItem value="high">{t("priority.high")}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <Label htmlFor="edit-story-points" className="text-[13px] font-medium text-foreground">
          {t("tasks.storyPointsLabel")}
        </Label>
        <Input
          id="edit-story-points"
          type="number"
          min="0"
          step="0.5"
          value={editStoryPoints}
          onChange={(e) => setEditStoryPoints(e.target.value)}
          className="border-border text-sm focus-visible:ring-primary"
        />
      </div>

      {canLinkIdea && (
        <div className="space-y-2">
          <Label htmlFor="edit-idea" className="text-[13px] font-medium text-foreground">
            {t("tasks.ideaLink.label")}
          </Label>
          <Select
            value={editIdeaUuid || NO_IDEA_VALUE}
            onValueChange={(value) => setEditIdeaUuid(value === NO_IDEA_VALUE ? "" : value)}
          >
            <SelectTrigger id="edit-idea" className="border-border text-sm focus:ring-primary">
              <SelectValue placeholder={t("tasks.ideaLink.none")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_IDEA_VALUE}>
                <span className="text-muted-foreground">{t("tasks.ideaLink.none")}</span>
              </SelectItem>
              {/* Keep the current link selectable even if it is outside the loaded options. */}
              {editIdeaUuid && !ideaOptions.some((idea) => idea.uuid === editIdeaUuid) && (
                <SelectItem value={editIdeaUuid}>
                  <span className="truncate">
                    {ideaSource?.uuid === editIdeaUuid ? ideaSource.title : t("tasks.ideaLink.current")}
                  </span>
                </SelectItem>
              )}
              {ideaOptions.map((idea) => (
                <SelectItem key={idea.uuid} value={idea.uuid}>
                  <span className="truncate">{idea.title}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{t("tasks.ideaLink.hint")}</p>
        </div>
      )}

      <div className="space-y-2">
        <Label className="text-[13px] font-medium text-foreground">
          {t("acceptanceCriteria.title")}
        </Label>
        <AcceptanceCriteriaEditor
          items={editCriteriaItems}
          onChange={setEditCriteriaItems}
        />
      </div>

      {/* Dependency picker for create mode */}
      {isCreateMode && (
        <div className="space-y-2">
          <Label className="text-[13px] font-medium text-foreground">
            {t("tasks.dependencies")}
          </Label>

          {/* Selected pending deps */}
          {pendingDeps.length > 0 && (
            <div className="space-y-1.5">
              {pendingDeps.map((dep) => (
                <div
                  key={dep.uuid}
                  className="group flex items-center justify-between rounded-lg bg-background p-2.5"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <GitBranch className="h-3.5 w-3.5 shrink-0 text-primary" />
                    <span className="text-xs text-foreground truncate">{dep.title}</span>
                    <Badge className={`shrink-0 text-[10px] ${statusColors[dep.status] || ""}`}>
                      {t(`status.${statusI18nKeys[dep.status] || dep.status}`)}
                    </Badge>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity ml-2 shrink-0"
                    onClick={() => setPendingDeps(prev => prev.filter(d => d.uuid !== dep.uuid))}
                  >
                    <X className="h-3.5 w-3.5 text-muted-foreground hover:text-destructive" />
                  </Button>
                </div>
              ))}
            </div>
          )}

          {/* Add dependency select */}
          {availableDepsForCreate.length > 0 && (
            <Select
              key={pendingDeps.length}
              onValueChange={(uuid) => {
                const found = allProjectTasks.find(t => t.uuid === uuid);
                if (found) {
                  setPendingDeps(prev => [...prev, found]);
                }
              }}
            >
              <SelectTrigger className="h-8 border-border text-xs text-muted-foreground focus:ring-primary">
                <div className="flex items-center gap-1.5">
                  <Plus className="h-3 w-3" />
                  <SelectValue placeholder={t("tasks.addDependency")} />
                </div>
              </SelectTrigger>
              <SelectContent>
                {availableDepsForCreate.map((t) => (
                  <SelectItem key={t.uuid} value={t.uuid}>
                    <span className="truncate">{t.title}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      )}
    </div>
  );

  const isSideBySide = mode === "sidebyside";

  return (
    <>
      {/* Backdrop — only in overlay mode (sidebyside uses parent's backdrop) */}
      {!isSideBySide && (
        <div
          className="fixed inset-0 z-40 bg-black/20"
          onClick={onClose}
        />
      )}

      {/* Panel — full-width on mobile, fixed 480px from md (768px) up. Matches
          the idea-detail-panel sidebar's `w-full md:w-[480px]` convention so all
          three panels share one breakpoint. */}
      <div
        className={`fixed top-14 md:top-0 flex h-[calc(100%-3.5rem)] md:h-full w-full md:w-[480px] flex-col bg-card shadow-xl border-l border-border ${
          isSideBySide
            ? `z-40 ${hasAnimated ? "" : "animate-in slide-in-from-right duration-300"}`
            : `z-50 right-0 ${hasAnimated ? "" : "animate-in slide-in-from-right duration-300"}`
        }`}
        style={isSideBySide ? { right: `${PANEL_WIDTH_PX}px` } : undefined}
      >
        {/* Panel Header */}
        <div className="flex items-center justify-between border-b border-secondary px-6 py-5">
          {onBack && (
            <Button
              variant="ghost"
              size="icon"
              className="mr-2 h-8 w-8 shrink-0"
              onClick={onBack}
            >
              <ArrowLeft className="h-4 w-4 text-muted-foreground" />
            </Button>
          )}
          <div className="flex-1 min-w-0">
            {isEditing ? (
              <h2 className="text-base font-semibold text-foreground">
                {isCreateMode ? t("tasks.createTaskTitle") : t("tasks.editTask")}
              </h2>
            ) : task ? (
              <>
                <h2 className="text-base font-semibold text-foreground truncate">
                  {task.title}
                </h2>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  {currentWorkflowStatus && (
                    <Badge variant="outline" className="gap-1.5 border-border text-foreground" data-testid="task-detail-workflow-status">
                      <span
                        className="wf-status-swatch h-2 w-2 shrink-0 rounded-full"
                        style={statusSwatchStyle(currentWorkflowStatus.color)}
                      />
                      {getWorkflowStatusDisplayLabel(currentWorkflowStatus, t)}
                    </Badge>
                  )}
                  <Badge className={statusColors[task.status] || ""} data-testid="task-detail-core-status">
                    {currentWorkflowStatus
                      ? `${t("taskWorkflow.coreLabel")}: ${t(`status.${statusI18nKeys[task.status] || task.status}`)}`
                      : t(`status.${statusI18nKeys[task.status] || task.status}`)}
                  </Badge>
                  <Badge className={priorityColors[task.priority] || ""}>
                    {t(`priority.${priorityI18nKeys[task.priority] || task.priority}`)}
                  </Badge>
                  {task.storyPoints && (
                    <span className="rounded bg-secondary px-2 py-0.5 text-xs font-medium text-muted-foreground">
                      {task.storyPoints}h
                    </span>
                  )}
                </div>
              </>
            ) : null}
          </div>

          <div className="flex items-center gap-2 ml-4">
            {task && !isEditing && canEdit && (
              <Button
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 border-border text-foreground"
                onClick={handleStartEdit}
              >
                <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="text-xs">{t("common.edit")}</span>
              </Button>
            )}
            <Button
              variant="outline"
              size="icon"
              className="h-8 w-8 border-border"
              onClick={isEditing && !isCreateMode ? handleCancelEdit : onClose}
            >
              <X className="h-4 w-4 text-muted-foreground" />
            </Button>
          </div>
        </div>

        {/* Panel Body - Scrollable */}
        <ScrollArea className="flex-1 min-h-0 [&_[data-slot=scroll-area-viewport]>div]:!block">
          <div className="flex min-h-full flex-col px-6 py-5">
            {isEditing ? (
              renderEditForm()
            ) : task ? (
              <motion.div key={task.uuid} variants={fadeIn} initial="initial" animate="animate">
                {/* Automation Paused Banner */}
                {task.workflowAutomation?.pausedAt && !automationResumedLocally && (
                  <div
                    role="alert"
                    data-testid="automation-paused-banner"
                    className="mb-4 flex flex-col gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-[#5a4618] dark:bg-[#332a12] dark:text-[#E0B44E]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 font-semibold">
                        <PauseCircle className="h-4 w-4 shrink-0" />
                        {t("taskWorkflow.automationPausedTitle")}
                      </span>
                      <Badge variant="outline" className="border-amber-400/50 text-[10px] text-amber-900 dark:text-[#E0B44E]">
                        {task.workflowAutomation.consecutiveAutomatedCount}/
                        {effectiveWorkflow?.automationMaxConsecutive ?? 8}
                      </Badge>
                    </div>
                    <p className="leading-relaxed">
                      {t("taskWorkflow.automationPausedDescription")}
                    </p>
                    {canEdit && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 w-fit gap-1.5 border-amber-400/60 bg-card text-xs text-foreground hover:bg-amber-100 dark:hover:bg-[#3a3016]"
                        disabled={resumingAutomation}
                        onClick={handleResumeAutomation}
                      >
                        <PlayCircle className="h-3.5 w-3.5" />
                        {resumingAutomation
                          ? t("common.processing")
                          : t("taskWorkflow.resumeAutomation")}
                      </Button>
                    )}
                  </div>
                )}

                {/* Workflow Binding & History Section */}
                {(currentBindingSummary?.enabled && (currentBindingSummary.primary || currentBindingSummary.backup)) || workflowHistory.length > 0 ? (
                  <div className="mb-5 space-y-3 rounded-lg border border-border bg-background p-3" data-testid="task-workflow-section">
                    {currentBindingSummary?.enabled && (currentBindingSummary.primary || currentBindingSummary.backup) && (
                      <div className="space-y-2">
                        <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                          <Bot className="h-3.5 w-3.5" />
                          {t("taskWorkflow.columnAutomation")}
                        </div>
                        <div className="space-y-1.5 text-xs">
                          {currentBindingSummary.primary && (
                            <div className="flex items-center justify-between gap-2">
                              <span className="flex items-center gap-1.5 text-foreground">
                                <AgentAvatar name={currentBindingSummary.primary.name} size={18} className="rounded-full" />
                                <span className="font-medium">{currentBindingSummary.primary.name}</span>
                                <span className="text-[10px] text-muted-foreground">({t("taskWorkflow.primary")})</span>
                              </span>
                              <Badge
                                variant="secondary"
                                className={
                                  currentBindingSummary.primary.online
                                    ? "bg-green-50 text-green-700 dark:bg-[#14281a] dark:text-[#6FD19A]"
                                    : "bg-amber-50 text-amber-800 dark:bg-[#332a12] dark:text-[#E0B44E]"
                                }
                              >
                                {currentBindingSummary.primary.online
                                  ? t("workflowBoard.agentOnline")
                                  : t("workflowBoard.agentOffline")}
                              </Badge>
                            </div>
                          )}
                          {currentBindingSummary.backup && (
                            <div className="flex items-center justify-between gap-2">
                              <span className="flex items-center gap-1.5 text-foreground">
                                <AgentAvatar name={currentBindingSummary.backup.name} size={18} className="rounded-full" />
                                <span className="font-medium">{currentBindingSummary.backup.name}</span>
                                <span className="text-[10px] text-muted-foreground">({t("taskWorkflow.backup")})</span>
                              </span>
                              <Badge
                                variant="secondary"
                                className={
                                  currentBindingSummary.backup.online
                                    ? "bg-green-50 text-green-700 dark:bg-[#14281a] dark:text-[#6FD19A]"
                                    : "bg-muted text-muted-foreground"
                                }
                              >
                                {currentBindingSummary.backup.online
                                  ? t("workflowBoard.agentOnline")
                                  : t("workflowBoard.agentOffline")}
                              </Badge>
                            </div>
                          )}
                          {currentBindingSummary.instructions && (
                            <p className="rounded bg-card p-2 text-[11px] text-muted-foreground">
                              {currentBindingSummary.instructions}
                            </p>
                          )}
                        </div>
                      </div>
                    )}

                    {workflowHistory.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                          {t("taskWorkflow.recentHistory")}
                        </div>
                        <div className="space-y-1">
                          {workflowHistory.map((item) => {
                            let parsed: Record<string, unknown> = {};
                            try {
                              if (typeof item.value === "string") {
                                parsed = JSON.parse(item.value);
                              } else if (item.value && typeof item.value === "object") {
                                parsed = item.value as Record<string, unknown>;
                              }
                            } catch {
                              // ignore malformed activity payload
                            }
                            const fromKey = typeof parsed.fromWorkflowStatusKey === "string" ? parsed.fromWorkflowStatusKey : null;
                            const toKey = typeof parsed.toWorkflowStatusKey === "string" ? parsed.toWorkflowStatusKey : null;
                            return (
                              <div key={item.uuid} className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                                <span className="truncate">
                                  <span className="font-medium text-foreground">{item.action}</span>
                                  {fromKey && toKey ? ` (${fromKey} → ${toKey})` : ""}
                                </span>
                                <span className="shrink-0">{formatDateTime(item.createdAt)}</span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                ) : null}

                {/* Assignee Section */}
                <div>
                  <label className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                    {t("common.assignee")}
                  </label>
                  <div className="mt-2 flex items-center gap-2.5 rounded-lg bg-background p-3">
                    {task.assignee ? (
                      <>
                        {isAgentAssignee(task.assignee) ? (
                          <AgentAvatar name={task.assignee.name} size={28} className="rounded-full" />
                        ) : (
                          <UserAvatar userUuid={task.assignee.uuid} name={task.assignee.name} avatarSeed={task.assignee.avatarSeed} size={28} decorative />
                        )}
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-foreground">
                            {task.assignee.name}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {isAgentAssignee(task.assignee)
                              ? `${t("common.agent")} • ${task.assignee.assignedAt ? formatDateTime(task.assignee.assignedAt) : ''}`
                              : t("common.user")}
                          </div>
                          {/* Pinned (host, cwd) place for an agent_instance assignee. */}
                          {task.assignee.type === "agent_instance" && task.assignee.instance && (
                            <div className="mt-1">
                              <AssigneeInstanceLine
                                cwd={task.assignee.instance.cwd}
                                host={task.assignee.instance.host}
                              />
                            </div>
                          )}
                        </div>
                      </>
                    ) : (
                      <span className="text-sm text-muted-foreground">{t("common.unassigned")}</span>
                    )}
                  </div>
                </div>

                {/* Active Workers Section */}
                {activeWorkers.length > 0 && (
                  <div className="mt-5">
                    <label className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                      {t("sessions.activeWorkers")}
                    </label>
                    <div className="mt-2 space-y-1.5">
                      {activeWorkers.map((worker) => (
                        <div
                          key={worker.sessionUuid}
                          className="flex items-center gap-2.5 rounded-lg bg-background p-2.5"
                        >
                          <div className="relative flex-shrink-0">
                            <AgentAvatar name={worker.agentName} size={28} className="rounded-full" />
                            <span className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full bg-green-500 ring-2 ring-background" />
                          </div>
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-foreground truncate">
                              {worker.sessionName}
                            </div>
                            <div className="text-[10px] text-muted-foreground">
                              {worker.agentName} · {formatRelativeTime(worker.checkinAt, t)}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Description Section */}
                <TaskDetailCollapsible title={t("common.description")}>
                  {task.description ? (
                    <div className="prose prose-sm max-w-none text-[13px] leading-relaxed text-foreground">
                      <MarkdownContent>{task.description}</MarkdownContent>
                    </div>
                  ) : (
                    <p className="text-sm italic text-muted-foreground">{t("common.noDescription")}</p>
                  )}
                </TaskDetailCollapsible>

                {/* Idea Section - Quick Task directly linked to an Idea */}
                {ideaSource && (
                  <TaskDetailCollapsible title={t("tasks.ideaLink.sourceLabel")}>
                    <a
                      href={`/projects/${projectUuid}/dashboard?panel=${ideaSource.uuid}`}
                      className="flex items-center justify-between rounded-lg bg-background p-3 hover:bg-[#F0EDE5] dark:hover:bg-[#26241f] transition-colors"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <Lightbulb className="h-3.5 w-3.5 shrink-0 text-primary" />
                        <span className="truncate text-xs text-foreground">{ideaSource.title}</span>
                      </div>
                    </a>
                  </TaskDetailCollapsible>
                )}

                {/* Source Section - only show if from proposal */}
                {source && (
                  <TaskDetailCollapsible title={t("common.source")}>
                    <a
                      href={`/projects/${projectUuid}/proposals/${source.uuid}`}
                      className="flex items-center justify-between rounded-lg bg-background p-3 hover:bg-[#F0EDE5] dark:hover:bg-[#26241f] transition-colors"
                    >
                      <div className="flex items-center gap-2">
                        <FileText className="h-3.5 w-3.5 text-primary" />
                        <span className="text-xs text-foreground">{source.title}</span>
                      </div>
                    </a>
                  </TaskDetailCollapsible>
                )}

                {/* Dependencies Section */}
                <TaskDetailCollapsible title={t("tasks.dependencies")}>
                  {depError && (
                    <div className="rounded-lg bg-destructive/10 p-2.5 text-xs text-destructive">
                      {depError}
                    </div>
                  )}

                  {isLoadingDeps ? (
                    <div className="flex items-center justify-center py-4">
                      <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                    </div>
                  ) : (
                    <>
                      {/* Depends On */}
                      {dependsOn.length > 0 && (
                        <div>
                          <div className="flex items-center gap-1.5 mb-1.5">
                            <ArrowRight className="h-3 w-3 text-muted-foreground" />
                            <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                              {t("tasks.dependsOn")}
                            </span>
                          </div>
                          <div className="space-y-1.5">
                            {dependsOn.map((dep) => (
                              <div
                                key={dep.uuid}
                                className="group flex items-center justify-between rounded-lg bg-background p-3"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <GitBranch className="h-3.5 w-3.5 shrink-0 text-primary" />
                                  <span className="text-xs text-foreground truncate">
                                    {dep.title}
                                  </span>
                                  <Badge className={`shrink-0 text-[10px] ${statusColors[dep.status] || ""}`}>
                                    {t(`status.${statusI18nKeys[dep.status] || dep.status}`)}
                                  </Badge>
                                </div>
                                {canEdit && (
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity ml-2 shrink-0"
                                  onClick={() => handleRemoveDependency(dep.uuid)}
                                >
                                  <X className="h-3.5 w-3.5 text-muted-foreground hover:text-destructive" />
                                </Button>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Depended By (blocked by this) */}
                      {dependedBy.length > 0 && (
                        <div className="mt-3">
                          <div className="flex items-center gap-1.5 mb-1.5">
                            <ArrowRight className="h-3 w-3 rotate-180 text-muted-foreground" />
                            <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                              {t("tasks.blockedByThis")}
                            </span>
                          </div>
                          <div className="space-y-1.5">
                            {dependedBy.map((dep) => (
                              <div
                                key={dep.uuid}
                                className="group flex items-center justify-between rounded-lg bg-background p-3"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <GitBranch className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                                  <span className="text-xs text-foreground truncate">
                                    {dep.title}
                                  </span>
                                  <Badge className={`shrink-0 text-[10px] ${statusColors[dep.status] || ""}`}>
                                    {t(`status.${statusI18nKeys[dep.status] || dep.status}`)}
                                  </Badge>
                                </div>
                                {canEdit && (
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity ml-2 shrink-0"
                                  onClick={() => handleRemoveDependedBy(dep.uuid)}
                                >
                                  <X className="h-3.5 w-3.5 text-muted-foreground hover:text-destructive" />
                                </Button>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {dependsOn.length === 0 && dependedBy.length === 0 && (
                        <p className="text-sm italic text-muted-foreground">{t("tasks.noDependencies")}</p>
                      )}

                      {/* Add Dependency */}
                      {canEdit && availableDepsForAdd.length > 0 && (
                        <div className="mt-3">
                          <Select
                            key={dependsOn.length}
                            onValueChange={(uuid) => handleAddDependency(uuid)}
                          >
                            <SelectTrigger className="h-8 border-border text-xs text-muted-foreground focus:ring-primary">
                              <div className="flex items-center gap-1.5">
                                <Plus className="h-3 w-3" />
                                <SelectValue placeholder={t("tasks.addDependency")} />
                              </div>
                            </SelectTrigger>
                            <SelectContent>
                              {availableDepsForAdd.map((t) => (
                                <SelectItem key={t.uuid} value={t.uuid}>
                                  <span className="truncate">{t.title}</span>
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      )}
                    </>
                  )}
                </TaskDetailCollapsible>

                {/* Acceptance Criteria Section - structured items or legacy markdown */}
                {hasAcceptanceCriteria && (() => {
                  const items = task.acceptanceCriteriaItems ?? [];
                  const summary = task.acceptanceSummary;
                  const hasStructured = items.length > 0;

                  const handleMarkCriterion = async (criterionUuid: string, newStatus: "passed" | "failed") => {
                    const result = await markCriteriaAction(task.uuid, [{ uuid: criterionUuid, status: newStatus }]);
                    if (result.success) {
                      router.refresh();
                    }
                  };

                  return (
                    <TaskDetailCollapsible
                      title={t("acceptanceCriteria.title")}
                      headerAccessory={hasStructured && summary ? (
                        <Badge className={criterionStatusColor(task.acceptanceStatus || "pending")} variant="secondary">
                          {t("acceptanceCriteria.progress", { passed: summary.passed, total: summary.total })}
                        </Badge>
                      ) : undefined}
                    >
                      {hasStructured ? (
                        <div className="space-y-2">
                          {items.map((item) => (
                            <Card key={item.uuid} className="p-3">
                              <div className="flex items-start gap-2">
                                <div className="mt-0.5 shrink-0">
                                  {criterionStatusIcon(item.status)}
                                </div>
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="text-xs text-foreground">{item.description}</span>
                                    <Badge variant="outline" className="text-[10px] shrink-0">
                                      {item.required ? t("acceptanceCriteria.required") : t("acceptanceCriteria.optional")}
                                    </Badge>
                                  </div>

                                  {/* Dual-track rows */}
                                  <div className="mt-2 space-y-1">
                                    <div className="flex items-center gap-2 text-[10px]">
                                      <span className="text-muted-foreground w-20 shrink-0">{t("acceptanceCriteria.devSelfCheck")}</span>
                                      <Badge className={`text-[10px] ${criterionStatusColor(item.devStatus)}`} variant="secondary">
                                        {criterionStatusIcon(item.devStatus)}
                                        <span className="ml-1">{t(`acceptanceCriteria.status.${item.devStatus}`)}</span>
                                      </Badge>
                                    </div>
                                    <div className="flex items-center gap-2 text-[10px]">
                                      <span className="text-muted-foreground w-20 shrink-0">{t("acceptanceCriteria.verification")}</span>
                                      <Badge className={`text-[10px] ${criterionStatusColor(item.status)}`} variant="secondary">
                                        {criterionStatusIcon(item.status)}
                                        <span className="ml-1">{t(`acceptanceCriteria.status.${item.status}`)}</span>
                                      </Badge>
                                    </div>
                                  </div>

                                  {/* Evidence — show both tracks separately */}
                                  {item.devEvidence && (
                                    <div className="mt-2 rounded bg-background p-2">
                                      <span className="text-[10px] font-medium text-muted-foreground">{t("acceptanceCriteria.devEvidence")}</span>
                                      <p className="text-[11px] text-foreground mt-0.5">{item.devEvidence}</p>
                                    </div>
                                  )}
                                  {item.evidence && (
                                    <div className="mt-2 rounded bg-background p-2">
                                      <span className="text-[10px] font-medium text-muted-foreground">{t("acceptanceCriteria.verifyEvidence")}</span>
                                      <p className="text-[11px] text-foreground mt-0.5">{item.evidence}</p>
                                    </div>
                                  )}

                                  {/* Admin action buttons (hidden for Viewers) */}
                                  {!canEdit ? null : item.status === "pending" ? (
                                    <div className="mt-2 flex gap-2">
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        className="h-8 min-h-[44px] sm:min-h-0 flex-1 sm:flex-none text-xs text-green-700 dark:text-[#6FD19A] border-green-200 dark:border-[#2a4a34] hover:bg-green-50 dark:hover:bg-[#14281a]"
                                        onClick={() => handleMarkCriterion(item.uuid, "passed")}
                                      >
                                        <CircleCheck className="h-3.5 w-3.5 mr-1" />
                                        {t("acceptanceCriteria.pass")}
                                      </Button>
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        className="h-8 min-h-[44px] sm:min-h-0 flex-1 sm:flex-none text-xs text-red-700 dark:text-[#F08078] border-red-200 dark:border-[#5a2a2e] hover:bg-red-50 dark:hover:bg-[#331619]"
                                        onClick={() => handleMarkCriterion(item.uuid, "failed")}
                                      >
                                        <CircleX className="h-3.5 w-3.5 mr-1" />
                                        {t("acceptanceCriteria.fail")}
                                      </Button>
                                    </div>
                                  ) : (
                                    <div className="mt-2">
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        className="h-7 min-h-[44px] sm:min-h-0 text-xs text-muted-foreground hover:text-foreground"
                                        onClick={async () => {
                                          const result = await resetCriterionAction(task.uuid, item.uuid);
                                          if (result.success) router.refresh();
                                        }}
                                      >
                                        {t("acceptanceCriteria.undoVerification")}
                                      </Button>
                                    </div>
                                  )}
                                </div>
                              </div>
                            </Card>
                          ))}

                          {/* Gate warning */}
                          {summary && (summary.requiredPending > 0 || summary.requiredFailed > 0) && (
                            <div className="flex items-center gap-2 rounded-lg bg-yellow-50 dark:bg-[#332a12] p-3 mt-2">
                              <AlertTriangle className="h-4 w-4 text-yellow-600 dark:text-[#E0B44E] shrink-0" />
                              <span className="text-xs text-yellow-700 dark:text-[#E0B44E]">
                                {t("acceptanceCriteria.gateBlocked", { count: summary.requiredPending + summary.requiredFailed })}
                              </span>
                            </div>
                          )}
                          {summary && summary.requiredPending === 0 && summary.requiredFailed === 0 && summary.required > 0 && (
                            <div className="flex items-center gap-2 rounded-lg bg-green-50 dark:bg-[#14281a] p-3 mt-2">
                              <CircleCheck className="h-4 w-4 text-green-600 dark:text-[#6FD19A] shrink-0" />
                              <span className="text-xs text-green-700 dark:text-[#6FD19A]">
                                {t("acceptanceCriteria.gateReady")}
                              </span>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="prose prose-sm max-w-none text-[13px] leading-relaxed text-foreground">
                          <MarkdownContent>{task.acceptanceCriteria ?? ""}</MarkdownContent>
                        </div>
                      )}
                    </TaskDetailCollapsible>
                  );
                })()}

                {/* References Section - external evidence */}
                <TaskDetailCollapsible title={t("references.title")}>
                  <ReferencesSection
                    targetType="task"
                    targetUuid={task.uuid}
                    canWrite
                    compact
                  />
                </TaskDetailCollapsible>

                {/* Activity & Comments Section - expanded by default, Comments tab active */}
                <TaskDetailCollapsible title={t("tasks.activityAndComments")} defaultOpen>
                  <TaskActivityCommentsTabs
                    taskUuid={task.uuid}
                    currentUserUuid={currentUserUuid}
                    activities={activities}
                    isLoadingActivities={isLoadingActivities}
                  />
                </TaskDetailCollapsible>
              </motion.div>
            ) : null}
          </div>
        </ScrollArea>

        {/* Panel Footer */}
        <div className="border-t border-secondary px-6 py-4">
          <div className="flex items-center gap-3">
            {isEditing ? (
              <>
                <Button
                  variant="outline"
                  className="border-border"
                  onClick={handleCancelEdit}
                  disabled={isSaving}
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  className="bg-primary hover:bg-[#B56A42] text-white"
                  onClick={handleSaveEdit}
                  disabled={isSaving || !editTitle.trim()}
                >
                  {isSaving ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      {t("common.saving")}
                    </>
                  ) : (
                    <>
                      <Check className="mr-2 h-4 w-4" />
                      {isCreateMode ? t("common.create") : t("tasks.saveChanges")}
                    </>
                  )}
                </Button>
              </>
            ) : task && canEdit ? (
              <>
                {/* Assign button - always available except for done/closed */}
                {task.status !== "done" && task.status !== "closed" && (
                  <Button
                    variant="outline"
                    className="border-border"
                    onClick={() => setShowAssignModal(true)}
                    disabled={isLoading}
                  >
                    <User className="mr-2 h-4 w-4" />
                    {t("common.assign")}
                  </Button>
                )}
                {canStart && (
                  <Button
                    className="flex-1 bg-[#1976D2] hover:bg-[#1565C0] text-white"
                    onClick={() => handleStatusChange("in_progress")}
                    disabled={isLoading}
                  >
                    <Play className="mr-2 h-4 w-4" />
                    {t("tasks.startWork")}
                  </Button>
                )}
                {canMarkToVerify && (
                  <Button
                    className="flex-1 bg-[#7B1FA2] hover:bg-[#6A1B9A] text-white"
                    onClick={() => handleStatusChange("to_verify")}
                    disabled={isLoading}
                  >
                    <Eye className="mr-2 h-4 w-4" />
                    {t("tasks.submitForReview")}
                  </Button>
                )}
                {canMarkDone && (
                  <Button
                    className="flex-1 bg-[#22C55E] hover:bg-[#16A34A] text-white"
                    onClick={() => handleStatusChange("done")}
                    disabled={isLoading}
                  >
                    <CheckCircle className="mr-2 h-4 w-4" />
                    {t("tasks.markAsVerified")}
                  </Button>
                )}
                {(task.status === "done" || task.status === "closed") && (
                  <div className="text-sm text-muted-foreground text-center w-full">
                    {t("tasks.taskCompleted")}
                  </div>
                )}
                <div className="ml-auto">
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button
                        variant="outline"
                        size="icon"
                        className="h-9 w-9 border-border text-[#D32F2F] dark:text-[#F08078] hover:bg-[#FFEBEE] dark:hover:bg-[#331619] hover:text-[#D32F2F] dark:hover:text-[#F08078] hover:border-[#D32F2F] dark:hover:border-[#F08078]"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>{t("tasks.deleteTask")}</AlertDialogTitle>
                        <AlertDialogDescription>
                          {t("tasks.deleteTaskConfirm", { title: task.title })}
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
                        <AlertDialogAction
                          variant="destructive"
                          onClick={handleDelete}
                          disabled={isDeleting}
                        >
                          {isDeleting ? (
                            <>
                              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                              {t("common.delete")}
                            </>
                          ) : (
                            t("common.delete")
                          )}
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              </>
            ) : null}
          </div>
        </div>
      </div>

      {/* Assign Task Modal */}
      {task && showAssignModal && (
        <AssignTaskModal
          task={task}
          projectUuid={projectUuid}
          currentUserUuid={currentUserUuid}
          onClose={() => setShowAssignModal(false)}
        />
      )}
    </>
  );
}
