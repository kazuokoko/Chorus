// src/app/(dashboard)/projects/[uuid]/documents/[documentUuid]/page.tsx
// Server Component - UUID obtained from URL

import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { FileText, ChevronRight } from "lucide-react";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { getDocument, listDocumentVersions } from "@/services/document.service";
import { getCurrentDocumentWorkflowRun, isActiveRunStatus } from "@/services/document-workflow.service";
import { requireProjectPageAccess, requireEntityInProject } from "../../access-guard";
import { DocumentActions } from "./document-actions";
import { DocumentContent } from "./document-content";
import { DocumentComments } from "./document-comments";
import { loadDocumentWorkflowPanelData } from "../document-workflow-view";
import { DocumentWorkflowPanel } from "@/components/documents/document-workflow-panel";
import { ImplementDocumentDialog } from "./implement-document-dialog";
import { DocTypeIcon } from "@/components/documents/doc-type-icon";
import { loadProjectCustomDocumentTypes } from "../../document-types-data";
import {
  documentTypeLabel,
  resolveDocumentTypePresentation,
} from "@/lib/document-types";

interface PageProps {
  params: Promise<{ uuid: string; documentUuid: string }>;
}

export default async function DocumentDetailPage({ params }: PageProps) {
  const { uuid: projectUuid, documentUuid } = await params;
  const t = await getTranslations();

  // Access gate: unauthenticated → /login, no project access → 404
  const { auth, accessLevel, project } = await requireProjectPageAccess(projectUuid);
  const canEdit = accessLevel !== "viewer";
  const customTypes = await loadProjectCustomDocumentTypes(
    auth.companyUuid,
    projectUuid,
  );
  // The document must belong to this project and be visible to the caller
  await requireEntityInProject(auth, "document", documentUuid, projectUuid);

  // Get Document details
  const document = await getDocument(auth.companyUuid, documentUuid);
  if (!document) {
    return (
      <div className="flex h-full flex-col items-center justify-center">
        <div className="text-muted-foreground">{t("documents.documentNotFound")}</div>
        <Link href={`/projects/${projectUuid}/documents`} className="mt-4 text-primary hover:underline">
          {t("documents.backToDocuments")}
        </Link>
      </div>
    );
  }

  // Load the active/latest workflow run only on the detail page (snapshot
  // content is never fetched for the documents list).
  const currentRun = await getCurrentDocumentWorkflowRun({
    companyUuid: auth.companyUuid,
    projectUuid,
    documentUuid,
  });
  const workflowPanel = currentRun
    ? await loadDocumentWorkflowPanelData({ companyUuid: auth.companyUuid, run: currentRun })
    : null;
  const hasActiveRun = !!currentRun && isActiveRunStatus(currentRun.status);
  const documentVersions = await listDocumentVersions(auth.companyUuid, documentUuid);
  const documentType = resolveDocumentTypePresentation(document.type, customTypes);
  const documentTypeLabelText = documentTypeLabel(documentType, t);
  return (
    <div className="flex h-full flex-col p-4 md:p-8">
      {/* Breadcrumb */}
      <div className="mb-6 flex items-center gap-2 text-sm">
        <Link href={`/projects/${projectUuid}/documents`} className="text-muted-foreground hover:text-foreground">
          {t("nav.documents")}
        </Link>
        <ChevronRight className="h-4 w-4 text-[#9A9A9A]" />
        <span className="text-foreground">{document.title}</span>
      </div>

      {/* Header */}
      <div className="mb-6 flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="flex items-start gap-3 md:gap-4">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-secondary md:h-12 md:w-12">
            <DocTypeIcon
              icon={documentType.icon}
              className="h-5 w-5 text-muted-foreground md:h-6 md:w-6"
            />
          </div>
          <div className="min-w-0">
            <div className="mb-1 flex items-center gap-2 md:gap-3">
              <Badge className={documentType.colorClass}>
                {documentTypeLabelText}
              </Badge>
              <span className="rounded bg-secondary px-2 py-0.5 text-xs font-medium text-muted-foreground">
                v{document.version}
              </span>
            </div>
            <h1 className="text-xl font-semibold text-foreground md:text-2xl">{document.title}</h1>
            {documentType.purpose && (
              <p className="mt-1 max-w-2xl text-[13px] text-muted-foreground">
                {documentType.purpose}
              </p>
            )}
            <div className="mt-1 flex items-center gap-3 text-sm text-muted-foreground md:mt-2">
              <span>{t("common.updated")} <FormattedDateTime date={document.updatedAt} /></span>
            </div>
          </div>
        </div>
        <DocumentActions
          documentUuid={documentUuid}
          projectUuid={projectUuid}
          documentTitle={document.title}
          canDelete={canEdit && (auth.type === "user" || auth.type === "super_admin")}
          canImplement={canEdit && project.documentFirstEnabled}
          hasActiveRun={hasActiveRun}
          implementControl={
            canEdit && project.documentFirstEnabled ? (
              <ImplementDocumentDialog
                projectUuid={projectUuid}
                documentUuid={documentUuid}
                documentTitle={document.title}
                hasActiveRun={hasActiveRun}
              />
            ) : null
          }
          exportDoc={{
            title: document.title,
            content: document.content ?? "",
            type: document.type,
            version: document.version,
            createdAt: document.createdAt,
            updatedAt: document.updatedAt,
            createdByName: document.createdBy?.name ?? "",
            projectName: document.project?.name ?? "",
          }}
        />
      </div>

      {/* Document-first workflow panel (active/latest run) */}
      {workflowPanel && (
        <div className="mb-6">
          <DocumentWorkflowPanel
            projectUuid={projectUuid}
            run={workflowPanel.run}
            elaboration={workflowPanel.elaboration}
            assignee={workflowPanel.assignee}
            canEdit={canEdit}
            customTypes={customTypes}
          />
        </div>
      )}

      {/* Content */}
      <div className="flex flex-1 flex-col gap-6 overflow-hidden lg:flex-row">
        {/* Main Content */}
        <div className="flex flex-1 flex-col gap-6 overflow-y-auto">
          <DocumentContent
            documentUuid={documentUuid}
            projectUuid={projectUuid}
            initialContent={document.content || ""}
          />

          {/* Comments */}
          <Card className="border-border p-4">
            <h3 className="mb-3 text-sm font-medium text-muted-foreground">{t("comments.title")}</h3>
            <DocumentComments
              documentUuid={documentUuid}
              currentUserUuid={auth.actorUuid}
            />
          </Card>
        </div>

        {/* Sidebar */}
        <div className="w-full space-y-4 lg:w-64 lg:flex-shrink-0">
          {/* Source Proposal */}
          {document.proposalUuid && (
            <Card className="border-border p-4">
              <h3 className="mb-3 text-sm font-medium text-muted-foreground">{t("documents.sourceProposal")}</h3>
              <Link
                href={`/projects/${projectUuid}/proposals/${document.proposalUuid}`}
                className="flex items-center gap-2 text-sm text-primary hover:underline"
              >
                <FileText className="h-4 w-4" />
                {t("documents.viewProposal")}
              </Link>
            </Card>
          )}

          {/* Details */}
          <Card className="border-border p-4">
            <h3 className="mb-3 text-sm font-medium text-muted-foreground">{t("common.details")}</h3>
            <dl className="space-y-2">
              <div className="flex justify-between text-sm">
                <dt className="text-[#9A9A9A]">{t("common.type")}</dt>
                <dd className="font-medium text-foreground">
                  {documentTypeLabelText}
                </dd>
              </div>
              <div className="flex justify-between text-sm">
                <dt className="text-[#9A9A9A]">{t("common.version")}</dt>
                <dd className="font-medium text-foreground">v{document.version}</dd>
              </div>
              <div className="flex justify-between text-sm">
                <dt className="text-[#9A9A9A]">{t("common.created")}</dt>
                <dd className="font-medium text-foreground">
                  <FormattedDateTime date={document.createdAt} />
                </dd>
              </div>
              <div className="flex justify-between text-sm">
                <dt className="text-[#9A9A9A]">{t("common.updated")}</dt>
                <dd className="font-medium text-foreground">
                  <FormattedDateTime date={document.updatedAt} />
                </dd>
              </div>
            </dl>
          </Card>

          {/* Source metadata for imported documents (immutable) */}
          {document.sourceType && document.sourceType !== "internal" && (
            <Card className="border-border p-4">
              <h3 className="mb-3 text-sm font-medium text-muted-foreground">
                {t("documents.sourceMetadata")}
              </h3>
              <dl className="space-y-1.5 text-xs">
                <div className="flex justify-between gap-2">
                  <dt className="text-muted-foreground">{t("documents.sourceType")}</dt>
                  <dd className="font-medium text-foreground">
                    {document.sourceType === "external_upload"
                      ? t("documents.importDialog.sourceUpload")
                      : t("documents.importDialog.sourcePaste")}
                  </dd>
                </div>
                {(() => {
                  const meta = (document.sourceMetadata || {}) as Record<string, unknown>;
                  return (
                    <>
                      {typeof meta.name === "string" && meta.name && (
                        <div className="flex justify-between gap-2">
                          <dt className="text-muted-foreground">{t("documents.importDialog.sourceNameLabel")}</dt>
                          <dd className="break-all text-right font-medium text-foreground">{meta.name}</dd>
                        </div>
                      )}
                      {typeof meta.url === "string" && meta.url && (
                        <div className="flex justify-between gap-2">
                          <dt className="text-muted-foreground">{t("documents.importDialog.sourceUrlLabel")}</dt>
                          <dd className="break-all text-right font-medium text-foreground">{meta.url}</dd>
                        </div>
                      )}
                      {typeof meta.originalFileName === "string" && meta.originalFileName && (
                        <div className="flex justify-between gap-2">
                          <dt className="text-muted-foreground">{t("documents.importDialog.fileNameLabel")}</dt>
                          <dd className="break-all text-right font-medium text-foreground">{meta.originalFileName}</dd>
                        </div>
                      )}
                      {typeof meta.importNote === "string" && meta.importNote && (
                        <div className="flex justify-between gap-2">
                          <dt className="text-muted-foreground">{t("documents.importDialog.importNoteLabel")}</dt>
                          <dd className="break-all text-right font-medium text-foreground">{meta.importNote}</dd>
                        </div>
                      )}
                      {typeof meta.contentHash === "string" && meta.contentHash && (
                        <div className="pt-1">
                          <dt className="text-muted-foreground">SHA-256</dt>
                          <dd className="mt-0.5 break-all font-mono text-[10px] text-foreground">{meta.contentHash}</dd>
                        </div>
                      )}
                    </>
                  );
                })()}
              </dl>
            </Card>
          )}

          {/* Version History */}
          <Card className="border-border p-4">
            <h3 className="mb-3 text-sm font-medium text-muted-foreground">{t("documents.versionHistory")}</h3>
            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="font-medium text-foreground">v{document.version}</span>
                <span className="text-xs text-[#9A9A9A]">{t("status.current")}</span>
              </div>
              {document.version > 1 && (
                <p className="text-xs text-[#9A9A9A]">
                  {document.version - 1} {t("documents.previousVersions")}
                </p>
              )}
              {documentVersions.length > 0 && (
                <div className="space-y-1 border-t border-secondary pt-2">
                  {documentVersions.slice(0, 5).map((version) => (
                    <div key={version.uuid} className="flex justify-between gap-2 text-[11px]">
                      <span className="font-medium text-foreground">v{version.version}</span>
                      <span className="truncate text-muted-foreground" title={version.snapshotReason}>
                        {version.snapshotReason}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
