// src/app/api/projects/[uuid]/workflow/reset/route.ts
// Explicit destructive reset from a project override back to template inheritance.

import type { NextRequest } from "next/server";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext, isUser } from "@/lib/auth";
import { requireProjectAccess } from "@/services/project-access.service";
import { getProjectWorkflowResetPlan, resetProjectWorkflowToTemplate } from "@/services/workflow.service";

type RouteContext = { params: Promise<{ uuid: string }> };

// GET previews the reset: per-column task counts, allowed targets and blockers.
export const GET = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    if (!isUser(auth)) return errors.forbidden("Only human project editors can manage project workflows");

    const { uuid: projectUuid } = await context.params;
    await requireProjectAccess(auth, projectUuid, "editor");
    return success(await getProjectWorkflowResetPlan(auth.companyUuid, projectUuid, auth.actorUuid));
  },
);

export const POST = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    // Workflow configuration is human-only in v1 so an agent cannot grant
    // itself additional workflow automation authority.
    if (!isUser(auth)) return errors.forbidden("Only human project editors can manage project workflows");

    const { uuid: projectUuid } = await context.params;
    await requireProjectAccess(auth, projectUuid, "editor");
    const body = await parseBody<{ migrationMap?: Record<string, string>; confirm?: boolean }>(request);
    if (body.confirm !== true) return errors.badRequest("Reset requires confirm=true");
    const result = await resetProjectWorkflowToTemplate(
      auth.companyUuid,
      projectUuid,
      body.migrationMap ?? {},
      { actorType: auth.type, actorUuid: auth.actorUuid },
    );
    return success(result);
  },
);
