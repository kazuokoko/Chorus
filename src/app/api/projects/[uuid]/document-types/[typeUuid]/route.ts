// src/app/api/projects/[uuid]/document-types/[typeUuid]/route.ts
// Legacy project document types API - compatibility wrappers for one shared custom type.

import type { NextRequest } from "next/server";
import { ApiError, parseBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { checkAgentPermission, getAuthContext, hasPermission, isAgent, isUser } from "@/lib/auth";
import { requireProjectAccess } from "@/services/project-access.service";
import {
  deleteDocumentType,
  getDocumentTypeByUuid,
  updateDocumentType,
  type UpdateDocumentTypeParams,
} from "@/services/document-type.service";

type RouteContext = { params: Promise<{ uuid: string; typeUuid: string }> };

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

// GET /api/projects/[uuid]/document-types/[typeUuid] - Get a custom type
export const GET = withErrorHandler<{ uuid: string; typeUuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    const denied = checkAgentPermission(auth, "document:read");
    if (denied) return denied;

    const { uuid: projectUuid, typeUuid } = await context.params;
    await requireProjectAccess(auth, projectUuid, "viewer");

    const documentType = await getDocumentTypeByUuid(auth.companyUuid, projectUuid, typeUuid);
    if (!documentType) {
      throw new ApiError("NOT_FOUND", "Document type not found", 404);
    }
    return success({ documentType });
  },
);

// PATCH /api/projects/[uuid]/document-types/[typeUuid] - Update a custom type
export const PATCH = withErrorHandler<{ uuid: string; typeUuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const { auth, denied } = await requireMutationActor(request);
    if (!auth) return denied;

    const { uuid: projectUuid, typeUuid } = await context.params;
    await requireProjectAccess(auth, projectUuid, "editor");

    const body = await parseBody<Partial<UpdateDocumentTypeParams>>(request);
    const documentType = await updateDocumentType({
      companyUuid: auth.companyUuid,
      projectUuid,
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

// DELETE /api/projects/[uuid]/document-types/[typeUuid] - Delete an unused custom type
export const DELETE = withErrorHandler<{ uuid: string; typeUuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const { auth, denied } = await requireMutationActor(request);
    if (!auth) return denied;

    const { uuid: projectUuid, typeUuid } = await context.params;
    await requireProjectAccess(auth, projectUuid, "editor");

    const result = await deleteDocumentType({
      companyUuid: auth.companyUuid,
      projectUuid,
      typeUuid,
    });
    return success(result);
  },
);
