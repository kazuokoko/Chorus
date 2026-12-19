// src/app/(dashboard)/projects/[uuid]/documents/page.tsx
// Server Component - UUID obtained from URL

import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FilePlus } from "lucide-react";
import { listDocuments } from "@/services/document.service";
import { requireProjectPageAccess } from "../access-guard";
import { CreateDocumentDialog } from "./create-document-dialog";
import { AnimatedEmptyState } from "@/components/animated-empty-state";
import { DocumentGrid } from "./document-grid";
import { ImportExternalDocumentDialog } from "./import-external-document-dialog";
import { loadProjectCustomDocumentTypes } from "../document-types-data";
import { buildDocumentTypeCatalog } from "@/lib/document-types";

interface PageProps {
  params: Promise<{ uuid: string }>;
  searchParams: Promise<{ type?: string }>;
}

export default async function DocumentsPage({ params, searchParams }: PageProps) {
  const { uuid: projectUuid } = await params;
  const { type: filter = "all" } = await searchParams;
  const t = await getTranslations();

  // Access gate: unauthenticated → /login, no project access → 404
  const { auth } = await requireProjectPageAccess(projectUuid);

  const customTypes = await loadProjectCustomDocumentTypes(
    auth.companyUuid,
    projectUuid,
  );
  const catalog = buildDocumentTypeCatalog(customTypes);

  // Get all Documents
  const { documents: allDocuments } = await listDocuments({
    companyUuid: auth.companyUuid,
    projectUuid,
    skip: 0,
    take: 1000,
  });

  // Calculate count per type
  const typeCounts = allDocuments.reduce((acc, doc) => {
    acc[doc.type] = (acc[doc.type] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  // Filter by selected type
  const filteredDocuments = filter === "all"
    ? allDocuments
    : allDocuments.filter((doc) => doc.type === filter);

  const filterTabs = catalog
    .map((entry) => ({
      key: entry.key,
      label:
        entry.label ??
        (entry.labelKey ? t(entry.labelKey) : t("documents.typeOther")),
      count: typeCounts[entry.key] || 0,
    }))
    .filter((entry) => entry.count > 0);

  return (
    <div className="p-4 md:p-8">
      {/* Header */}
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-foreground">{t("documents.title")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("documents.subtitle")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ImportExternalDocumentDialog
            projectUuid={projectUuid}
            customTypes={customTypes}
          />
          <CreateDocumentDialog
            projectUuid={projectUuid}
            customTypes={customTypes}
          />
        </div>
      </div>

      {/* Filter Tabs */}
      <div className="mb-6 flex gap-2 overflow-x-auto border-b border-border pb-4">
        <Link href={`/projects/${projectUuid}/documents`}>
          <Button variant={filter === "all" ? "default" : "ghost"} size="sm">
            {t("documents.all")} ({allDocuments.length})
          </Button>
        </Link>
        {filterTabs.map((entry) => (
          <Link
            key={entry.key}
            href={`/projects/${projectUuid}/documents?type=${encodeURIComponent(entry.key)}`}
          >
            <Button variant={filter === entry.key ? "default" : "ghost"} size="sm">
              {entry.label} ({entry.count})
            </Button>
          </Link>
        ))}
      </div>

      {/* Documents Grid */}
      {filteredDocuments.length === 0 ? (
        <AnimatedEmptyState>
          <Card className="flex flex-col items-center justify-center p-12 text-center border-border">
            <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-[#E8F5E9] dark:bg-[#14281a]">
              <FilePlus className="h-8 w-8 text-[#5A9E6F] dark:text-[#6FD19A]" />
            </div>
            <h3 className="mb-2 text-lg font-medium text-foreground">{t("documents.noDocuments")}</h3>
            <p className="mb-6 max-w-sm text-sm text-muted-foreground">{t("documents.noDocumentsDesc")}</p>
            <CreateDocumentDialog
              projectUuid={projectUuid}
              customTypes={customTypes}
            />
          </Card>
        </AnimatedEmptyState>
      ) : (
        <DocumentGrid
          documents={filteredDocuments}
          projectUuid={projectUuid}
          customTypes={customTypes}
        />
      )}
    </div>
  );
}
