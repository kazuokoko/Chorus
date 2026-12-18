// /projects/[uuid]/workflow-runs/[runUuid]
// Standalone document-first workflow run detail (notification-center links +
// direct deep links). The same panel also renders inside the Document detail page.

import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ChevronRight, FileText, Workflow } from "lucide-react";
import { requireProjectPageAccess, requireEntityInProject } from "../../access-guard";
import { getDocumentWorkflowRun } from "@/services/document-workflow.service";
import { loadDocumentWorkflowPanelData } from "../../documents/document-workflow-view";
import { DocumentWorkflowPanel } from "@/components/documents/document-workflow-panel";

interface PageProps {
  params: Promise<{ uuid: string; runUuid: string }>;
}

export default async function WorkflowRunDetailPage({ params }: PageProps) {
  const { uuid: projectUuid, runUuid } = await params;
  const t = await getTranslations();

  const { auth, accessLevel } = await requireProjectPageAccess(projectUuid);
  await requireEntityInProject(auth, "document_workflow_run", runUuid, projectUuid);

  const run = await getDocumentWorkflowRun({ companyUuid: auth.companyUuid, runUuid });
  if (!run) notFound();

  const panelData = await loadDocumentWorkflowPanelData({ companyUuid: auth.companyUuid, run });
  const canEdit = accessLevel !== "viewer";
  const documentExists = !!run.currentDocument;
  const title =
    run.currentDocument?.title ??
    run.inputSnapshot?.documentTitle ??
    run.normalizedSnapshot?.documentTitle ??
    t("documentWorkflow.panel.title");

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6 p-4 md:p-8">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Link href={`/projects/${projectUuid}/documents`} className="text-muted-foreground hover:text-foreground">
          {t("nav.documents")}
        </Link>
        <ChevronRight className="h-4 w-4 text-muted-foreground" />
        {documentExists ? (
          <Link
            href={`/projects/${projectUuid}/documents/${run.documentUuid}`}
            className="text-muted-foreground hover:text-foreground"
          >
            {title}
          </Link>
        ) : (
          <span className="text-muted-foreground">{title}</span>
        )}
      </div>

      <div className="flex items-start gap-3">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-secondary">
          <Workflow className="h-6 w-6 text-primary" />
        </div>
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-foreground md:text-2xl">
            {t("documentWorkflow.page.title")}
          </h1>
          <p className="mt-1 flex items-center gap-2 text-sm text-muted-foreground">
            <FileText className="h-4 w-4" />
            <span className="break-all">{title}</span>
          </p>
        </div>
      </div>

      <DocumentWorkflowPanel
        projectUuid={projectUuid}
        run={panelData.run}
        elaboration={panelData.elaboration}
        assignee={panelData.assignee}
        canEdit={canEdit}
        documentExists={documentExists}
      />
    </div>
  );
}
