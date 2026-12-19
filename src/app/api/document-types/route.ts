// src/app/api/document-types/route.ts
// Workspace document types API - List and Create. Custom types are shared by
// every project in the company; project-scoped routes remain as compatibility
// wrappers for older clients.

import type { NextRequest } from "next/server";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { checkAgentPermission, getAuthContext, hasPermission, isAgent, isUser } from "@/lib/auth";
import {
  createDocumentType,
  listEffectiveDocumentTypes,
  listManagedDocumentTypes,
  type CreateDocumentTypeParams,
} from "@/services/document-type.service";

// GET /api/document-types - List shared workspace document types.
// Default: effective catalog (built-ins + enabled custom types).
// ?includeDisabled=true: management catalog (built-ins + all custom rows).
export const GET = withErrorHandler(async (request: NextRequest) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const denied = checkAgentPermission(auth, "document:read");
  if (denied) return denied;

  const url = new URL(request.url);
  const includeDisabled = ["1", "true"].includes(
    (url.searchParams.get("includeDisabled") ?? "").toLowerCase(),
  );

  const documentTypes = includeDisabled
    ? await listManagedDocumentTypes(auth.companyUuid)
    : await listEffectiveDocumentTypes(auth.companyUuid);

  return success({ documentTypes });
});

// POST /api/document-types - Create a shared custom document type.
export const POST = withErrorHandler(async (request: NextRequest) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();

  if (isAgent(auth)) {
    if (!hasPermission(auth, "document:write")) {
      return errors.forbidden("Missing permission: document:write");
    }
  } else if (!isUser(auth)) {
    return errors.forbidden("Only users or permitted agents can manage document types");
  }

  const body = await parseBody<Partial<CreateDocumentTypeParams>>(request);
  const documentType = await createDocumentType({
    companyUuid: auth.companyUuid,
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
});
