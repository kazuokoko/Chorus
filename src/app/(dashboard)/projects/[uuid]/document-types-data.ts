// Server-only loader for a project's custom document type catalog.
// Wrapped in React cache so layout + page share ONE request-scoped registry
// read (the service itself also memoizes within the request context).

import { cache } from "react";
import { listManagedDocumentTypes } from "@/services/document-type.service";
import type { ProjectDocumentType } from "@/lib/document-types";
import logger from "@/lib/logger";

export const loadProjectCustomDocumentTypes = cache(
  async (
    companyUuid: string,
    projectUuid: string,
  ): Promise<ProjectDocumentType[]> => {
    try {
      const types = await listManagedDocumentTypes(companyUuid, projectUuid);
      return types
        .filter((type) => !type.builtIn)
        .map((type) => ({
          uuid: type.uuid ?? undefined,
          key: type.key,
          label: type.label,
          purpose: type.purpose,
          color: type.color,
          icon: type.icon,
          sortOrder: type.sortOrder,
          enabled: type.enabled,
          builtIn: false,
          createdAt: type.createdAt ?? undefined,
          updatedAt: type.updatedAt ?? undefined,
        }));
    } catch (err) {
      // Falling back to built-ins keeps document pages usable even if the
      // registry read fails transiently; management actions still surface errors.
      logger.warn({ err, projectUuid }, "Failed to load custom document types; using built-in fallback");
      return [];
    }
  },
);
