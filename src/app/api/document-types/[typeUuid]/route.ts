// src/app/api/document-types/[typeUuid]/route.ts
// Workspace document types API - Get, Update and Delete one shared custom type.

import type { NextRequest } from "next/server";
import { ApiError, parseBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { checkAgentPermission, getAuthContext, hasPermission, isAgent, isUser } from "@/lib/auth";
import {
  deleteDocumentType,
  getDocumentTypeByUuid,
  updateDocumentType,
  type UpdateDocumentTypeParams,
} from "@/services/document-type.service";

type RouteContext = { params: Promise<{ typeUuid: string }> };

async function requireMutationActor(request: NextRequest) {
  const auth = await getAuthContext(request);
  if (!auth) return { auth: null, denied: errors.unauthorized() };
  if (isAgent(auth)) {
    if (!hasPermission(auth, "document:write")) {
      return { auth: null, denied: errors.forbidden("Missing permission: document:write") };
    }
  } else if (!isUser(auth)) {
    return { auth: null, denied: errors.forbidden("Only users or permitted agents can manage document types") };
  }
  return { auth, denied: null };
}

// GET /api/document-types/[typeUuid] - Get a shared custom type.
export const GET = withErrorHandler<{ typeUuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    const denied = checkAgentPermission(auth, "document:read");
    if (denied) return denied;

    const { typeUuid } = await context.params;
    const documentType = await getDocumentTypeByUuid(auth.companyUuid, undefined, typeUuid);
    if (!documentType) {
      throw new ApiError("NOT_FOUND", "Document type not found", 404);
    }
    return success({ documentType });
  },
);

// PATCH /api/document-types/[typeUuid] - Update a shared custom type.
export const PATCH = withErrorHandler<{ typeUuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const { auth, denied } = await requireMutationActor(request);
    if (!auth) return denied;

    const { typeUuid } = await context.params;
    const body = await parseBody<Partial<UpdateDocumentTypeParams>>(request);
    const documentType = await updateDocumentType({
      companyUuid: auth.companyUuid,
      typeUuid,
      key: body.key,
      label: body.label,
      purpose: body.purpose,
      color: body.color,
      icon: body.icon,
      sortOrder: body.sortOrder,
      enabled: body.enabled,
      actorUuid: auth.actorUuid,
    });

    return success({ documentType });
  },
);

// DELETE /api/document-types/[typeUuid] - Delete an unused shared custom type.
export const DELETE = withErrorHandler<{ typeUuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const { auth, denied } = await requireMutationActor(request);
    if (!auth) return denied;

    const { typeUuid } = await context.params;
    const result = await deleteDocumentType({
      companyUuid: auth.companyUuid,
      typeUuid,
    });
    return success(result);
  },
);
