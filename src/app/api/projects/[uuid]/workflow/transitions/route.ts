// src/app/api/projects/[uuid]/workflow/transitions/route.ts
// Atomic replacement of the project override directed transition graph.

import type { NextRequest } from "next/server";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext, isUser } from "@/lib/auth";
import { requireProjectAccess } from "@/services/project-access.service";
import { replaceProjectWorkflowTransitions } from "@/services/workflow.service";

type RouteContext = { params: Promise<{ uuid: string }> };

export const PUT = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    // Workflow configuration is human-only in v1 so an agent cannot grant
    // itself additional workflow automation authority.
    if (!isUser(auth)) return errors.forbidden("Only human project editors can manage project workflows");

    const { uuid: projectUuid } = await context.params;
    await requireProjectAccess(auth, projectUuid, "editor");
    const body = await parseBody<{ transitions?: Parameters<typeof replaceProjectWorkflowTransitions>[2] }>(request);
    if (!Array.isArray(body.transitions)) {
      return errors.validationError({ transitions: "transitions must be an array" });
    }
    const result = await replaceProjectWorkflowTransitions(
      auth.companyUuid,
      projectUuid,
      body.transitions,
      { actorType: auth.type, actorUuid: auth.actorUuid },
    );
    return success(result);
  },
);
