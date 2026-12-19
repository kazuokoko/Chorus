"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import {
  buildDocumentTypeCatalog,
  getEffectiveDocumentTypes,
  type DocumentTypePresentation,
  type ProjectDocumentType,
} from "@/lib/document-types";

export interface DocumentTypesContextValue {
  /** All custom rows for the project, including disabled ones. */
  customTypes: ProjectDocumentType[];
  /** Built-ins in fixed order followed by all custom rows. */
  catalog: DocumentTypePresentation[];
  /** Built-ins followed by enabled custom types (new choices). */
  effectiveTypes: DocumentTypePresentation[];
}

const EMPTY_CUSTOM_TYPES: ProjectDocumentType[] = [];

const DocumentTypesContext = createContext<DocumentTypesContextValue>({
  customTypes: EMPTY_CUSTOM_TYPES,
  catalog: buildDocumentTypeCatalog(EMPTY_CUSTOM_TYPES),
  effectiveTypes: getEffectiveDocumentTypes(EMPTY_CUSTOM_TYPES),
});

/**
 * Provide a project's custom document types to client components below the
 * project layout. The default (no provider) exposes only built-in types so
 * isolated component tests keep working without extra setup.
 */
export function DocumentTypesProvider({
  customTypes,
  children,
}: {
  customTypes: ProjectDocumentType[];
  children: ReactNode;
}) {
  const value = useMemo<DocumentTypesContextValue>(
    () => ({
      customTypes,
      catalog: buildDocumentTypeCatalog(customTypes),
      effectiveTypes: getEffectiveDocumentTypes(customTypes),
    }),
    [customTypes],
  );
  return (
    <DocumentTypesContext.Provider value={value}>
      {children}
    </DocumentTypesContext.Provider>
  );
}

export function useDocumentTypes(): DocumentTypesContextValue {
  return useContext(DocumentTypesContext);
}
