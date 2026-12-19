// src/app/api/projects/[uuid]/document-types/route.ts
// Legacy project document types API - compatibility wrappers for the shared
// workspace catalog. UUID-Based Architecture: all operations use UUIDs.

import type { NextRequest } from "next/server";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { checkAgentPermission, getAuthContext, hasPermission, isAgent, isUser } from "@/lib/auth";
import { requireProjectAccess } from "@/services/project-access.service";
import {
  createDocumentType,
  listEffectiveDocumentTypes,
  listManagedDocumentTypes,
  type CreateDocumentTypeParams,
} from "@/services/document-type.service";

type RouteContext = { params: Promise<{ uuid: string }> };

// GET /api/projects/[uuid]/document-types - List document types
// Default: effective catalog (built-ins + enabled custom types).
// ?includeDisabled=true: management catalog (built-ins + all custom rows).
export const GET = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    const denied = checkAgentPermission(auth, "document:read");
    if (denied) return denied;

    const { uuid: projectUuid } = await context.params;
    await requireProjectAccess(auth, projectUuid, "viewer");

    const url = new URL(request.url);
    const includeDisabled = ["1", "true"].includes(
      (url.searchParams.get("includeDisabled") ?? "").toLowerCase(),
    );

    const documentTypes = includeDisabled
      ? await listManagedDocumentTypes(auth.companyUuid, projectUuid)
      : await listEffectiveDocumentTypes(auth.companyUuid, projectUuid);

    return success({ documentTypes });
  },
);

// POST /api/projects/[uuid]/document-types - Create custom document type
export const POST = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();

    if (isAgent(auth)) {
      if (!hasPermission(auth, "document:write")) {
        return errors.forbidden("Missing permission: document:write");
      }
    } else if (!isUser(auth)) {
      return errors.forbidden("Only users or permitted agents can manage document types");
    }

    const { uuid: projectUuid } = await context.params;
    await requireProjectAccess(auth, projectUuid, "editor");

    const body = await parseBody<Partial<CreateDocumentTypeParams>>(request);
    const documentType = await createDocumentType({
      companyUuid: auth.companyUuid,
      projectUuid,
      key: body.key as string,
      label: body.label as string,
      purpose: body.purpose as string,
      color: body.color,
      icon: body.icon,
      sortOrder: body.sortOrder,
      enabled: body.enabled,
      actorUuid: auth.actorUuid,
    });

    return success({ documentType });
  },
);
