"use client";

import type { ReactNode } from "react";
import { ExportDropdown } from "@/components/export-dropdown";
import { DeleteDocumentButton } from "@/components/documents/delete-document-button";
import type { ExportableDocument } from "@/types/export";

interface DocumentActionsProps {
  documentUuid: string;
  projectUuid: string;
  documentTitle: string;
  canDelete: boolean;
  canImplement?: boolean;
  hasActiveRun?: boolean;
  implementControl?: ReactNode;
  exportDoc?: ExportableDocument;
}

export function DocumentActions({
  documentUuid,
  projectUuid,
  documentTitle,
  canDelete,
  canImplement = false,
  implementControl,
  exportDoc,
}: DocumentActionsProps) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {canImplement && implementControl}
      {exportDoc ? (
        <ExportDropdown document={exportDoc} />
      ) : (
        <ExportDropdown documentUuid={documentUuid} />
      )}
      {canDelete && (
        <DeleteDocumentButton
          documentUuid={documentUuid}
          documentTitle={documentTitle}
          projectUuid={projectUuid}
        />
      )}
    </div>
  );
}
