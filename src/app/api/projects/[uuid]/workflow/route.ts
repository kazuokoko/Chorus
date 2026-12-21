// src/app/api/projects/[uuid]/workflow/route.ts
// Effective workflow read API. Viewer access is sufficient; the service layer
// performs all company/project-scoped resolution.

import type { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { checkAgentPermission, getAuthContext } from "@/lib/auth";
import { requireProjectAccess } from "@/services/project-access.service";
import { getEffectiveWorkflow, serializeEffectiveWorkflow } from "@/services/workflow.service";

type RouteContext = { params: Promise<{ uuid: string }> };

export const GET = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    const denied = checkAgentPermission(auth, "project:read");
    if (denied) return denied;

    const { uuid: projectUuid } = await context.params;
    await requireProjectAccess(auth, projectUuid, "viewer");
    const workflow = serializeEffectiveWorkflow(
      await getEffectiveWorkflow(auth.companyUuid, projectUuid),
    );
    return success({ workflow });
  },
);
