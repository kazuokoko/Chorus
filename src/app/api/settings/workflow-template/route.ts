// src/app/api/settings/workflow-template/route.ts
// Workspace settings API — company default workflow template.
// GET: any workspace member (users always; agents need project:read).
// PUT: workspace-settings administration rules — users manage workspace
// settings directly; agents require the project:admin permission bit, so
// project editors (project:write) cannot mutate the company template even
// though they may edit project-level overrides.

import type { NextRequest } from "next/server";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext, hasPermission, isAgent, isUser } from "@/lib/auth";
import {
  getCompanyDefaultTemplateDetail,
  updateCompanyDefaultTemplate,
  type UpdateTemplateInput,
} from "@/services/workflow-template.service";
import { mapTemplateServiceError, requireTemplateMutationActor } from "./shared";

// GET /api/settings/workflow-template — company default template detail.
export const GET = withErrorHandler(async (request: NextRequest) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  if (isAgent(auth) && !hasPermission(auth, "project:read")) {
    return errors.forbidden("Missing permission: project:read");
  }
  if (!isAgent(auth) && !isUser(auth)) {
    return errors.forbidden("Only workspace members can read the workflow template");
  }

  const detail = await getCompanyDefaultTemplateDetail(auth.companyUuid);
  return success(detail);
});

// PUT /api/settings/workflow-template — atomic template update, one revision
// increment per successful save.
export const PUT = withErrorHandler(async (request: NextRequest) => {
  const auth = await getAuthContext(request);
  const { auth: actor, denied } = requireTemplateMutationActor(auth);
  if (!actor) return denied;

  const body = await parseBody<UpdateTemplateInput>(request);
  try {
    const result = await updateCompanyDefaultTemplate(actor.companyUuid, body, {
      actorType: actor.type,
      actorUuid: actor.actorUuid,
    });
    return success(result);
  } catch (error) {
    mapTemplateServiceError(error);
  }
});
