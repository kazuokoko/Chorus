"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "@/hooks/use-progress-router";
import { useTranslations } from "next-intl";
import {
  Bot,
  CheckCircle2,
  FileCode2,
  FileText,
  GitBranch,
  ListChecks,
  Loader2,
  MessageSquareWarning,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { MarkdownContent } from "@/components/markdown-content";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { useDocumentTypes } from "@/contexts/document-types-context";
import {
  documentTypeLabel,
  resolveDocumentTypePresentation,
  type ProjectDocumentType,
} from "@/lib/document-types";
import {
  approveDocumentSurveyAction,
  cancelDocumentWorkflowRunAction,
  requestDocumentSurveyChangesAction,
} from "@/app/(dashboard)/projects/[uuid]/documents/document-workflow-actions";
import { DocumentWorkflowElaboration } from "./document-workflow-elaboration";
import type {
  WorkflowAssigneeView,
  WorkflowElaborationView,
  WorkflowRunView,
  WorkflowSnapshotView,
} from "./document-workflow-types";

const STEPS = [
  "surveying",
  "clarifying",
  "survey_review",
  "planning",
  "proposal_review",
  "implementing",
  "verifying",
  "done",
] as const;

const STATUS_LABEL_KEYS: Record<string, string> = {
  surveying: "status.surveying",
  clarifying: "status.clarifying",
  survey_review: "status.survey_review",
  planning: "status.planning",
  proposal_review: "status.proposal_review",
  implementing: "status.implementing",
  verifying: "status.verifying",
  done: "status.done",
  cancelled: "status.cancelled",
};

const STATUS_BADGE_CLASSES: Record<string, string> = {
  surveying: "border-0 bg-[#E3F2FD] text-[#1976D2] dark:bg-[#13253a] dark:text-[#5AA9F0]",
  clarifying: "border-0 bg-[#FFF3E0] text-[#E65100] dark:bg-[#3a2a12] dark:text-[#F0A050]",
  survey_review: "border-0 bg-[#F3E5F5] text-[#7B1FA2] dark:bg-[#281630] dark:text-[#C98FE0]",
  planning: "border-0 bg-[#E8F5E9] text-[#2E7D32] dark:bg-[#14281a] dark:text-[#6FD19A]",
  proposal_review: "border-0 bg-[#E3F2FD] text-[#1976D2] dark:bg-[#13253a] dark:text-[#5AA9F0]",
  implementing: "border-0 bg-[#E0F2F1] text-[#00796B] dark:bg-[#12292a] dark:text-[#4FD1C0]",
  verifying: "border-0 bg-[#FFF8E1] text-[#9A6B00] dark:bg-[#332a12] dark:text-[#E0B44E]",
  done: "border-0 bg-[#E8F5E9] text-[#2E7D32] dark:bg-[#14281a] dark:text-[#6FD19A]",
  cancelled: "border-0 bg-[#F5F5F5] text-[#6B6B6B] dark:bg-[#1e1e20] dark:text-[#aba29a]",
};

const FINDING_LABELS: Record<string, string> = {
  scopeUnderstood: "findings.scopeUnderstood",
  existingImplementation: "findings.existingImplementation",
  missingPieces: "findings.missingPieces",
  contradictions: "findings.contradictions",
  contradiction: "findings.contradictions",
  ambiguities: "findings.ambiguities",
  ambiguity: "findings.ambiguities",
  assumptions: "findings.assumptions",
  assumption: "findings.assumptions",
  risks: "findings.risks",
  risk: "findings.risks",
  recommendedNormalizedChanges: "findings.recommendedChanges",
  recommendedChanges: "findings.recommendedChanges",
  repoScanAttestation: "findings.repoScanAttestation",
};

const REPO_ATTESTATION_FIELDS: Array<{ keys: string[]; labelKey: string }> = [
  { keys: ["host"], labelKey: "repoAttestation.host" },
  { keys: ["cwd", "root"], labelKey: "repoAttestation.cwd" },
  { keys: ["repoUrl", "remoteUrl", "remote"], labelKey: "repoAttestation.remote" },
  { keys: ["branch"], labelKey: "repoAttestation.branch" },
  { keys: ["commit", "commitHash", "head"], labelKey: "repoAttestation.commit" },
  { keys: ["scannedAt", "attestedAt"], labelKey: "repoAttestation.scannedAt" },
  { keys: ["fileCount", "filesScanned"], labelKey: "repoAttestation.fileCount" },
  { keys: ["manifestHash", "manifest"], labelKey: "repoAttestation.manifestHash" },
  { keys: ["evidencePaths", "evidence"], labelKey: "repoAttestation.evidencePaths" },
  { keys: ["exclusions", "excluded"], labelKey: "repoAttestation.exclusions" },
];

const REPO_ATTESTATION_MAPPED_KEYS = new Set(REPO_ATTESTATION_FIELDS.flatMap((field) => field.keys));

interface DocumentWorkflowPanelProps {
  projectUuid: string;
  run: WorkflowRunView;
  elaboration: WorkflowElaborationView;
  assignee: WorkflowAssigneeView;
  canEdit: boolean;
  documentExists?: boolean;
  customTypes?: ProjectDocumentType[];
}

function formatFindingItem(item: unknown): string {
  if (item === null || item === undefined) return "";
  if (typeof item === "string") return item;
  if (typeof item === "number" || typeof item === "boolean") return String(item);
  if (typeof item === "object") {
    const obj = item as Record<string, unknown>;
    for (const key of ["description", "text", "title", "message", "summary"]) {
      if (typeof obj[key] === "string" && obj[key]) return obj[key] as string;
    }
    return JSON.stringify(item, null, 2);
  }
  return String(item);
}

function normalizeFindings(raw: unknown): Array<{ key: string; items: string[] }> {
  if (raw === null || raw === undefined) return [];
  if (typeof raw === "string") {
    return raw.trim() ? [{ key: "summary", items: [raw] }] : [];
  }
  if (Array.isArray(raw)) {
    const items = raw.map(formatFindingItem).filter(Boolean);
    return items.length ? [{ key: "summary", items }] : [];
  }
  if (typeof raw === "object") {
    const sections: Array<{ key: string; items: string[] }> = [];
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (value === null || value === undefined) continue;
      const items = Array.isArray(value)
        ? value.map(formatFindingItem).filter(Boolean)
        : [formatFindingItem(value)].filter(Boolean);
      if (items.length > 0) sections.push({ key, items });
    }
    return sections;
  }
  return [];
}

function formatFieldValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "—";
    return value.map(formatFindingItem).join(", ");
  }
  return JSON.stringify(value, null, 2);
}

function SnapshotCard({
  title,
  snapshot,
  emptyLabel,
  onView,
  t,
  resolveTypeLabel,
}: {
  title: string;
  snapshot: WorkflowSnapshotView | null;
  emptyLabel: string;
  onView: (title: string, snapshot: WorkflowSnapshotView) => void;
  t: ReturnType<typeof useTranslations>;
  resolveTypeLabel: (type: string) => string;
}) {
  return (
    <div className="rounded-lg border border-border p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h4 className="text-xs font-semibold text-foreground">{title}</h4>
        {snapshot && (
          <Badge variant="secondary" className="text-[11px]">
            v{snapshot.version}
          </Badge>
        )}
      </div>
      {snapshot ? (
        <dl className="space-y-1 text-xs">
          <div className="flex justify-between gap-2">
            <dt className="text-muted-foreground">{t("common.type")}</dt>
            <dd className="text-right font-medium text-foreground">
              {resolveTypeLabel(snapshot.documentType)}
            </dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="text-muted-foreground">{t("documentWorkflow.snapshots.reason")}</dt>
            <dd className="text-right font-medium text-foreground">{snapshot.snapshotReason}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="text-muted-foreground">{t("documentWorkflow.snapshots.created")}</dt>
            <dd className="text-right font-medium text-foreground">
              <FormattedDateTime date={snapshot.createdAt} />
            </dd>
          </div>
          <div className="pt-1">
            <dt className="text-muted-foreground">{t("documentWorkflow.snapshots.hash")}</dt>
            <dd className="mt-0.5 break-all font-mono text-[11px] text-foreground">
              {snapshot.contentHash}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="text-xs text-muted-foreground">{emptyLabel}</p>
      )}
      {snapshot && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-2 h-7 border-border text-xs"
          onClick={() => onView(title, snapshot)}
        >
          {t("documentWorkflow.snapshots.viewSnapshot")}
        </Button>
      )}
    </div>
  );
}

export function DocumentWorkflowPanel({
  projectUuid,
  run: initialRun,
  elaboration: initialElaboration,
  assignee,
  canEdit,
  documentExists = true,
  customTypes,
}: DocumentWorkflowPanelProps) {
  const t = useTranslations();
  const tw = useTranslations("documentWorkflow");
  const router = useRouter();
  const context = useDocumentTypes();
  const catalogTypes = customTypes ?? context.customTypes;
  const resolveTypeLabel = (type: string) =>
    documentTypeLabel(resolveDocumentTypePresentation(type, catalogTypes), t);

  const [run, setRun] = useState(initialRun);
  const [elaboration, setElaboration] = useState(initialElaboration);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [approveOpen, setApproveOpen] = useState(false);
  const [approveNote, setApproveNote] = useState("");
  const [changesOpen, setChangesOpen] = useState(false);
  const [changesNote, setChangesNote] = useState("");
  const [changesError, setChangesError] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [snapshotDialog, setSnapshotDialog] = useState<{ title: string; snapshot: WorkflowSnapshotView } | null>(null);

  useEffect(() => {
    setRun(initialRun);
  }, [initialRun]);
  useEffect(() => {
    setElaboration(initialElaboration);
  }, [initialElaboration]);

  const isTerminal = run.status === "done" || run.status === "cancelled";
  const isReviewGate = run.status === "survey_review";
  const inImplementation = run.status === "implementing" || run.status === "verifying";
  const currentStepIndex = STEPS.indexOf(run.status as (typeof STEPS)[number]);

  const findingsSections = useMemo(
    () => normalizeFindings(run.surveyFindings),
    [run.surveyFindings],
  );

  const repoSnapshotObj =
    run.repoSnapshot && typeof run.repoSnapshot === "object" && !Array.isArray(run.repoSnapshot)
      ? (run.repoSnapshot as Record<string, unknown>)
      : null;
  const repoScanConfigObj =
    run.repoScanConfig && typeof run.repoScanConfig === "object" && !Array.isArray(run.repoScanConfig)
      ? (run.repoScanConfig as Record<string, unknown>)
      : null;

  const handleApprove = async () => {
    setPendingAction("approve");
    setActionError(null);
    const result = await approveDocumentSurveyAction(run.uuid, approveNote.trim() || undefined);
    setPendingAction(null);
    if (!result.success) {
      setActionError(result.error);
      return;
    }
    if (result.run) setRun(result.run as WorkflowRunView);
    setApproveOpen(false);
    setApproveNote("");
    router.refresh();
  };

  const handleRequestChanges = async () => {
    if (!changesNote.trim()) {
      setChangesError(tw("gates.noteRequired"));
      return;
    }
    setPendingAction("changes");
    setChangesError(null);
    setActionError(null);
    const result = await requestDocumentSurveyChangesAction(run.uuid, changesNote.trim());
    setPendingAction(null);
    if (!result.success) {
      setChangesError(result.error);
      return;
    }
    if (result.run) setRun(result.run as WorkflowRunView);
    setChangesOpen(false);
    setChangesNote("");
    router.refresh();
  };

  const handleCancel = async () => {
    setPendingAction("cancel");
    setCancelError(null);
    setActionError(null);
    const result = await cancelDocumentWorkflowRunAction(run.uuid, {
      reason: cancelReason.trim() || null,
      confirm: true,
    });
    setPendingAction(null);
    if (!result.success) {
      setCancelError(result.error);
      return;
    }
    if (result.run) setRun(result.run as WorkflowRunView);
    setCancelOpen(false);
    setCancelReason("");
    router.refresh();
  };

  return (
    <div className="space-y-4" data-testid="document-workflow-panel" data-run-status={run.status}>
      {/* Header + stepper */}
      <Card className="border-border p-5">
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold text-foreground">
                {tw("panel.title")}
              </h2>
              <Badge variant="secondary" className="text-[11px]">
                {tw(`workflowType.${run.workflowType}`)}
              </Badge>
              <Badge className={STATUS_BADGE_CLASSES[run.status] || ""}>
                {tw(STATUS_LABEL_KEYS[run.status] || run.status)}
              </Badge>
              {run.revisionCount > 0 && (
                <Badge variant="outline" className="text-[11px]">
                  {tw("panel.revisionCount", { count: run.revisionCount })}
                </Badge>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <Bot className="h-3.5 w-3.5" />
                {tw("panel.assignee")}:{" "}
                <span className="font-medium text-foreground">{assignee.displayName}</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span
                  className={`inline-block h-2 w-2 rounded-full ${
                    assignee.online
                      ? "bg-emerald-500"
                      : "bg-[#C9A227] dark:bg-[#E0B44E]"
                  }`}
                />
                {assignee.online
                  ? tw("panel.assigneeOnline")
                  : run.surveyScope === "document_only"
                    ? tw("panel.assigneeWaiting")
                    : tw("panel.assigneeOffline")}
              </span>
              {run.cwdHost && (
                <span className="break-all font-mono text-[11px]">
                  {run.cwdHost}
                  {run.runtimeCwd ? ` · ${run.runtimeCwd}` : ""}
                </span>
              )}
            </div>
            {!isTerminal && !assignee.online && (
              <p className="rounded-lg border border-border bg-secondary/60 px-3 py-2 text-xs text-muted-foreground">
                {run.surveyScope === "document_only"
                  ? tw("panel.offlineQueueNote")
                  : tw("panel.offlineDocumentAndCodeNote")}
              </p>
            )}
          </div>
          {canEdit && !isTerminal && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-fit border-border text-destructive hover:text-destructive"
              disabled={pendingAction !== null}
              onClick={() => {
                setCancelError(null);
                setCancelOpen(true);
              }}
            >
              <XCircle className="mr-1.5 h-3.5 w-3.5" />
              {tw("panel.cancelRun")}
            </Button>
          )}
        </div>

        {/* State machine stepper */}
        <div className="mt-5 overflow-x-auto pb-1">
          <ol className="flex min-w-[680px] items-center gap-1">
            {STEPS.map((step, index) => {
              const completed = currentStepIndex > index && run.status !== "cancelled";
              const current = run.status === step;
              return (
                <li key={step} className="flex flex-1 items-center gap-1">
                  <div className="flex min-w-0 flex-col items-center gap-1 text-center">
                    <span
                      className={`flex h-6 w-6 items-center justify-center rounded-full border text-[10px] font-semibold ${
                        current
                          ? "border-primary bg-primary text-white"
                          : completed
                            ? "border-emerald-500 bg-emerald-50 text-emerald-700 dark:bg-[#14281a] dark:text-[#6FD19A]"
                            : "border-border bg-secondary text-muted-foreground"
                      }`}
                    >
                      {completed ? "✓" : index + 1}
                    </span>
                    <span
                      className={`max-w-[92px] text-[10px] leading-tight ${
                        current ? "font-semibold text-foreground" : "text-muted-foreground"
                      }`}
                    >
                      {tw(STATUS_LABEL_KEYS[step])}
                    </span>
                  </div>
                  {index < STEPS.length - 1 && (
                    <span
                      className={`h-px flex-1 ${
                        completed ? "bg-emerald-500" : "bg-border"
                      }`}
                    />
                  )}
                </li>
              );
            })}
          </ol>
        </div>

        {run.status === "cancelled" && (
          <div className="mt-4 flex items-start gap-2 rounded-lg border border-border bg-secondary px-3 py-2 text-xs text-muted-foreground">
            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <div>
              <p className="font-medium text-foreground">{tw("panel.cancelledTitle")}</p>
              {run.failureReason && (
                <p className="mt-0.5">
                  {tw("panel.cancelReasonLabel")}: {run.failureReason}
                </p>
              )}
              {run.cancelledAt && (
                <p className="mt-0.5">
                  <FormattedDateTime date={run.cancelledAt} />
                </p>
              )}
            </div>
          </div>
        )}
      </Card>

      {/* Survey configuration + repo attestation */}
      <Card className="border-border p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <FileCode2 className="h-4 w-4 text-primary" />
            {tw("survey.title")}
          </h3>
          <Badge variant="secondary" className="text-[11px]">
            {run.surveyScope === "document_and_code"
              ? tw("survey.scopeDocumentAndCode")
              : tw("survey.scopeDocumentOnly")}
          </Badge>
        </div>

        {repoScanConfigObj && Object.keys(repoScanConfigObj).length > 0 && (
          <div className="mt-3 rounded-lg border border-border p-3">
            <p className="mb-1.5 text-xs font-medium text-foreground">{tw("survey.repoScanConfig")}</p>
            <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-[11px] text-muted-foreground">
              {JSON.stringify(repoScanConfigObj, null, 2)}
            </pre>
          </div>
        )}

        <div className="mt-3 rounded-lg border border-border p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-medium text-foreground">{tw("repoAttestation.title")}</p>
            <Badge className="border-0 bg-[#E3F2FD] text-[11px] text-[#1976D2] dark:bg-[#13253a] dark:text-[#5AA9F0]">
              <ShieldCheck className="mr-1 h-3 w-3" />
              {tw("repoAttestation.agentAttested")}
            </Badge>
          </div>

          {run.surveyScope === "document_only" ? (
            <p className="text-xs text-muted-foreground">{tw("repoAttestation.noCodeScan")}</p>
          ) : repoSnapshotObj ? (
            <dl className="grid gap-x-4 gap-y-2 text-xs sm:grid-cols-2">
              {REPO_ATTESTATION_FIELDS.map((field) => {
                const value = field.keys
                  .map((key) => repoSnapshotObj[key])
                  .find((candidate) => candidate !== undefined && candidate !== null);
                if (value === undefined) return null;
                return (
                  <div key={field.labelKey} className="min-w-0">
                    <dt className="text-muted-foreground">{tw(field.labelKey)}</dt>
                    <dd className="break-all font-mono text-[11px] text-foreground">
                      {formatFieldValue(value)}
                    </dd>
                  </div>
                );
              })}
              {Object.entries(repoSnapshotObj)
                .filter(([key]) => !REPO_ATTESTATION_MAPPED_KEYS.has(key))
                .map(([key, value]) => (
                  <div key={`extra-${key}`} className="min-w-0">
                    <dt className="break-all font-mono text-muted-foreground">{key}</dt>
                    <dd className="break-all font-mono text-[11px] text-foreground">
                      {formatFieldValue(value)}
                    </dd>
                  </div>
                ))}
              {Object.keys(repoSnapshotObj).length === 0 && (
                <p className="text-xs text-muted-foreground">{tw("repoAttestation.noAttestation")}</p>
              )}
            </dl>
          ) : (
            <p className="text-xs text-muted-foreground">{tw("repoAttestation.noAttestation")}</p>
          )}
        </div>
      </Card>

      {/* Bound snapshots */}
      <Card className="border-border p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <GitBranch className="h-4 w-4 text-primary" />
            {tw("snapshots.title")}
          </h3>
          {run.currentDocument && (
            <span className="text-xs text-muted-foreground">
              {tw("snapshots.currentVersion", { version: run.currentDocument.version })}
            </span>
          )}
        </div>

        {run.currentDocument?.divergedFromNormalized && run.normalizedSnapshot && (
          <div
            role="status"
            data-testid="snapshot-divergence-alert"
            className="mb-3 flex items-start gap-2 rounded-lg border border-[#E8C48A] bg-[#FFF8E1] px-3 py-2 text-xs text-[#9A6B00] dark:border-[#5a431c] dark:bg-[#332a12] dark:text-[#E0B44E]"
          >
            <MessageSquareWarning className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              {tw("snapshots.diverged", {
                current: run.currentDocument.version,
                normalized: run.normalizedSnapshot.version,
              })}{" "}
              {tw("snapshots.bindingNote")}
            </span>
          </div>
        )}
        {!documentExists && (
          <p className="mb-3 text-xs text-muted-foreground">{tw("snapshots.documentDeleted")}</p>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <SnapshotCard
            title={tw("snapshots.input")}
            snapshot={run.inputSnapshot}
            emptyLabel={tw("snapshots.missing")}
            onView={(title, snapshot) => setSnapshotDialog({ title, snapshot })}
            t={t}
            resolveTypeLabel={resolveTypeLabel}
          />
          <SnapshotCard
            title={tw("snapshots.normalized")}
            snapshot={run.normalizedSnapshot}
            emptyLabel={tw("snapshots.noNormalized")}
            onView={(title, snapshot) => setSnapshotDialog({ title, snapshot })}
            t={t}
            resolveTypeLabel={resolveTypeLabel}
          />
        </div>
      </Card>

      {/* Findings */}
      <Card className="border-border p-5">
        <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
          <ListChecks className="h-4 w-4 text-primary" />
          {tw("findings.title")}
        </h3>
        {findingsSections.length === 0 ? (
          <p className="text-xs text-muted-foreground">{tw("findings.empty")}</p>
        ) : (
          <div className="space-y-3">
            {findingsSections.map((section) => (
              <div key={section.key}>
                <p className="mb-1 text-xs font-semibold text-foreground">
                  {FINDING_LABELS[section.key]
                    ? tw(FINDING_LABELS[section.key])
                    : section.key}
                </p>
                <ul className="list-disc space-y-1 pl-5 text-sm text-foreground">
                  {section.items.map((item, index) => (
                    <li key={`${section.key}-${index}`} className="whitespace-pre-wrap break-words">
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Survey report */}
      <Card className="border-border p-5">
        <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
          <FileText className="h-4 w-4 text-primary" />
          {tw("report.title")}
        </h3>
        {run.surveyReport?.trim() ? (
          <div className="prose prose-sm max-w-none text-foreground">
            <MarkdownContent>{run.surveyReport}</MarkdownContent>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{tw("report.empty")}</p>
        )}
      </Card>

      {/* Elaboration Q&A */}
      <Card className="border-border p-5">
        <DocumentWorkflowElaboration
          runUuid={run.uuid}
          elaboration={elaboration}
          canEdit={canEdit}
          onUpdated={({ run: updatedRun, elaboration: updatedElaboration }) => {
            if (updatedRun) setRun(updatedRun);
            if (updatedElaboration) setElaboration(updatedElaboration);
            router.refresh();
          }}
        />
      </Card>

      {/* Human gate + review info */}
      <Card className="border-border p-5">
        <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
          <CheckCircle2 className="h-4 w-4 text-primary" />
          {tw("gates.title")}
        </h3>

        {(run.surveyReviewNote || run.surveyReviewedAt) && (
          <div className="mb-3 rounded-lg border border-border bg-secondary/50 p-3 text-xs">
            {run.surveyReviewedAt && (
              <p className="text-muted-foreground">
                {tw("gates.reviewedAt")}: <FormattedDateTime date={run.surveyReviewedAt} />
              </p>
            )}
            {run.surveyReviewNote && (
              <p className="mt-1 whitespace-pre-wrap text-foreground">{run.surveyReviewNote}</p>
            )}
          </div>
        )}

        {actionError && (
          <p role="alert" className="mb-3 rounded-lg bg-destructive/10 p-2 text-xs text-destructive">
            {actionError}
          </p>
        )}

        {isReviewGate && canEdit ? (
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">{tw("gates.reviewPrompt")}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                disabled={pendingAction !== null}
                onClick={() => {
                  setActionError(null);
                  setApproveOpen(true);
                }}
                className="bg-primary text-white hover:bg-[#B56A42]"
              >
                {tw("gates.approveSurvey")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pendingAction !== null}
                onClick={() => {
                  setChangesError(null);
                  setChangesOpen(true);
                }}
                className="border-border"
              >
                {tw("gates.requestChanges")}
              </Button>
            </div>
          </div>
        ) : isReviewGate ? (
          <p className="text-xs text-muted-foreground">{tw("gates.onlyReviewers")}</p>
        ) : (
          <p className="text-xs text-muted-foreground">
            {tw("gates.statusHint", { status: tw(STATUS_LABEL_KEYS[run.status] || run.status) })}
          </p>
        )}
      </Card>

      {/* Linked proposal / tasks */}
      {run.proposalUuid && (
        <Card className="border-border p-5">
          <h3 className="mb-3 text-sm font-semibold text-foreground">{tw("links.title")}</h3>
          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm" variant="outline" className="border-border">
              <Link href={`/projects/${projectUuid}/proposals/${run.proposalUuid}`}>
                {tw("links.viewProposal")}
              </Link>
            </Button>
            <Button asChild size="sm" variant="outline" className="border-border">
              <Link href={`/projects/${projectUuid}/tasks?proposalUuids=${run.proposalUuid}`}>
                {tw("links.viewTasks")}
              </Link>
            </Button>
            {run.normalizedSnapshot && documentExists && (
              <Button asChild size="sm" variant="outline" className="border-border">
                <Link href={`/projects/${projectUuid}/documents/${run.documentUuid}`}>
                  {tw("links.viewDocument")}
                </Link>
              </Button>
            )}
          </div>
        </Card>
      )}

      {/* Approve survey dialog */}
      <Dialog open={approveOpen} onOpenChange={setApproveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tw("gates.approveDialogTitle")}</DialogTitle>
            <DialogDescription>{tw("gates.approveDialogDescription")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="approve-note" className="text-xs font-medium text-foreground">
              {tw("gates.approveNoteLabel")}
            </Label>
            <Textarea
              id="approve-note"
              value={approveNote}
              onChange={(e) => setApproveNote(e.target.value)}
              rows={3}
              placeholder={tw("gates.approveNotePlaceholder")}
            />
            {actionError && <p role="alert" className="text-xs text-destructive">{actionError}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setApproveOpen(false)} disabled={pendingAction !== null}>
              {t("common.cancel")}
            </Button>
            <Button
              onClick={handleApprove}
              disabled={pendingAction !== null}
              className="bg-primary text-white hover:bg-[#B56A42]"
            >
              {pendingAction === "approve" ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {tw("gates.approving")}
                </>
              ) : (
                tw("gates.confirmApprove")
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Request changes dialog */}
      <Dialog open={changesOpen} onOpenChange={setChangesOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tw("gates.requestChangesDialogTitle")}</DialogTitle>
            <DialogDescription>{tw("gates.requestChangesDialogDescription")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="changes-note" className="text-xs font-medium text-foreground">
              {tw("gates.requestChangesNoteLabel")} *
            </Label>
            <Textarea
              id="changes-note"
              value={changesNote}
              onChange={(e) => {
                setChangesNote(e.target.value);
                setChangesError(null);
              }}
              rows={4}
              placeholder={tw("gates.requestChangesNotePlaceholder")}
            />
            {changesError && <p role="alert" className="text-xs text-destructive">{changesError}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setChangesOpen(false)} disabled={pendingAction !== null}>
              {t("common.cancel")}
            </Button>
            <Button
              onClick={handleRequestChanges}
              disabled={pendingAction !== null || !changesNote.trim()}
              className="bg-primary text-white hover:bg-[#B56A42]"
            >
              {pendingAction === "changes" ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {tw("gates.submitting")}
                </>
              ) : (
                tw("gates.confirmRequestChanges")
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Cancel run dialog */}
      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tw("panel.cancelDialogTitle")}</DialogTitle>
            <DialogDescription>
              {inImplementation
                ? tw("panel.cancelImplementingWarning")
                : tw("panel.cancelDialogDescription")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="cancel-reason" className="text-xs font-medium text-foreground">
              {tw("panel.cancelReasonLabel")}
            </Label>
            <Textarea
              id="cancel-reason"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              rows={3}
              placeholder={tw("panel.cancelReasonPlaceholder")}
            />
            {cancelError && <p role="alert" className="text-xs text-destructive">{cancelError}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelOpen(false)} disabled={pendingAction !== null}>
              {tw("panel.keepRun")}
            </Button>
            <Button
              variant="destructive"
              onClick={handleCancel}
              disabled={pendingAction !== null}
            >
              {pendingAction === "cancel" ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {tw("panel.cancelling")}
                </>
              ) : (
                tw("panel.confirmCancel")
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Snapshot content dialog */}
      <Dialog
        open={snapshotDialog !== null}
        onOpenChange={(open) => {
          if (!open) setSnapshotDialog(null);
        }}
      >
        <DialogContent className="max-h-[90svh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {snapshotDialog?.title} · v{snapshotDialog?.snapshot.version}
            </DialogTitle>
            <DialogDescription>
              {tw("snapshots.dialogDescription", {
                type: resolveTypeLabel(snapshotDialog?.snapshot.documentType || "other"),
                reason: snapshotDialog?.snapshot.snapshotReason || "",
              })}
            </DialogDescription>
          </DialogHeader>
          <div className="prose prose-sm max-w-none text-foreground">
            {snapshotDialog?.snapshot.content?.trim() ? (
              <MarkdownContent>{snapshotDialog.snapshot.content}</MarkdownContent>
            ) : (
              <p className="text-sm italic text-muted-foreground">{t("common.noContent")}</p>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
