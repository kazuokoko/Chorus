"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Workflow } from "lucide-react";
import { useRouter } from "@/hooks/use-progress-router";
import { useRealtimeEntityTypeEvent } from "@/contexts/realtime-context";
import { WorkflowRunStatusBadge } from "@/components/documents/workflow-run-status-badge";

export interface ActiveWorkflowRunItem {
  uuid: string;
  projectUuid: string;
  documentUuid: string;
  documentTitle: string | null;
  documentType: string | null;
  status: string;
  surveyScope: string;
  createdAt: string;
  updatedAt: string;
}

interface ActiveWorkflowRunsProps {
  projectUuid: string;
  runs: ActiveWorkflowRunItem[];
}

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

/**
 * Project Overview section listing active document workflow runs alongside the
 * feature list. Subscribes to workflow-run realtime events and refreshes the
 * server data so status changes appear without a manual reload.
 */
export function ActiveWorkflowRuns({ projectUuid, runs }: ActiveWorkflowRunsProps) {
  const t = useTranslations("projectOverview.workflowRuns");
  const tw = useTranslations("documentWorkflow");
  const router = useRouter();
  useRealtimeEntityTypeEvent("document_workflow_run", () => {
    router.refresh();
  });

  if (runs.length === 0) return null;

  return (
    <section
      data-testid="active-workflow-runs"
      aria-label={t("title")}
      className="rounded-xl border border-border bg-card px-4 py-3"
    >
      <div className="mb-2 flex items-center gap-2">
        <Workflow className="h-4 w-4 text-primary" />
        <h2 className="text-[13px] font-semibold text-foreground">{t("title")}</h2>
        <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] text-muted-foreground">
          {runs.length}
        </span>
      </div>
      <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {runs.map((run) => {
          const title = run.documentTitle?.trim() || t("untitledDocument");
          const statusLabelKey = STATUS_LABEL_KEYS[run.status];
          const statusLabel = statusLabelKey ? tw(statusLabelKey) : run.status;
          return (
            <li key={run.uuid}>
              <Link
                href={`/projects/${projectUuid}/workflow-runs/${run.uuid}`}
                aria-label={`${t("openRun")}: ${title}`}
                className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-[12px] transition-colors hover:border-primary hover:bg-accent"
              >
                <span className="min-w-0 truncate font-medium text-foreground">{title}</span>
                <WorkflowRunStatusBadge status={run.status} label={statusLabel} className="shrink-0" />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
