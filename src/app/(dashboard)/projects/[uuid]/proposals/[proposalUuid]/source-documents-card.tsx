// Sidebar card for document-input proposals: source document(s) + workflow run
// deep link (Document → run → Proposal traceability).

import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { FileText, ArrowUpRight, Workflow } from "lucide-react";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import {
  documentTypeLabel,
  resolveDocumentTypePresentation,
  type ProjectDocumentType,
} from "@/lib/document-types";

interface SourceDocument {
  uuid: string;
  title: string;
  type: string;
}

interface SourceDocumentsCardProps {
  documents: SourceDocument[];
  projectUuid: string;
  workflowRunUuid?: string | null;
  customTypes?: ProjectDocumentType[];
}

export async function SourceDocumentsCard({
  documents,
  projectUuid,
  workflowRunUuid,
  customTypes = [],
}: SourceDocumentsCardProps) {
  const t = await getTranslations();
  if (documents.length === 0 && !workflowRunUuid) return null;

  return (
    <Card className="border-border rounded-2xl gap-0 overflow-hidden py-0 shadow-none">
      <CardHeader className="border-b border-secondary px-5 py-4">
        <div className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-primary" />
          <CardTitle className="text-[13px] font-semibold text-foreground">
            {t("proposals.sourceDocuments")}
          </CardTitle>
        </div>
      </CardHeader>
      <CardContent className="space-y-2 px-5 py-3">
        {documents.map((doc) => (
          <Link
            key={doc.uuid}
            href={`/projects/${projectUuid}/documents/${doc.uuid}`}
            className="flex w-full items-center gap-2 rounded-lg bg-secondary px-3 py-2 text-left transition-colors hover:bg-[#EDE9E3] dark:hover:bg-[#2a2a2e]"
          >
            <FileText className="h-3.5 w-3.5 shrink-0 text-primary" />
            <span className="flex-1 truncate text-xs font-medium text-primary">
              {doc.title}
            </span>
            <span className="shrink-0 text-[10px] text-muted-foreground">
              {documentTypeLabel(resolveDocumentTypePresentation(doc.type, customTypes), t)}
            </span>
            <ArrowUpRight className="h-3 w-3 shrink-0 text-muted-foreground" />
          </Link>
        ))}
        {workflowRunUuid && (
          <Link
            href={`/projects/${projectUuid}/workflow-runs/${workflowRunUuid}`}
            className="flex w-full items-center gap-2 rounded-lg bg-secondary px-3 py-2 text-left transition-colors hover:bg-[#EDE9E3] dark:hover:bg-[#2a2a2e]"
          >
            <Workflow className="h-3.5 w-3.5 shrink-0 text-primary" />
            <span className="flex-1 truncate text-xs font-medium text-primary">
              {t("proposals.viewWorkflowRun")}
            </span>
            <ArrowUpRight className="h-3 w-3 shrink-0 text-muted-foreground" />
          </Link>
        )}
      </CardContent>
    </Card>
  );
}
