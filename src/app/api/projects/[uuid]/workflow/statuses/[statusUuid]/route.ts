// src/app/api/projects/[uuid]/workflow/statuses/[statusUuid]/route.ts
// Project override workflow-status update/archive/delete.

import type { NextRequest, NextResponse } from "next/server";
import type { AuthContext } from "@/types/auth";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext, isUser } from "@/lib/auth";
import { requireProjectAccess } from "@/services/project-access.service";
import { deleteProjectWorkflowStatus, updateProjectWorkflowStatus } from "@/services/workflow.service";

type RouteContext = { params: Promise<{ uuid: string; statusUuid: string }> };

async function requireWorkflowEditor(
  request: NextRequest,
  projectUuid: string,
): Promise<{ auth: AuthContext } | { error: NextResponse }> {
  const auth = await getAuthContext(request);
  if (!auth) return { error: errors.unauthorized() } as const;
  // Workflow configuration is human-only in v1 so an agent cannot grant
  // itself additional workflow automation authority.
  if (!isUser(auth)) {
    return { error: errors.forbidden("Only human project editors can manage project workflows") } as const;
  }
  await requireProjectAccess(auth, projectUuid, "editor");
  return { auth } as const;
}

export const PATCH = withErrorHandler<{ uuid: string; statusUuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const { uuid: projectUuid, statusUuid } = await context.params;
    const gate = await requireWorkflowEditor(request, projectUuid);
    if ("error" in gate) return gate.error;
    const body = await parseBody<Parameters<typeof updateProjectWorkflowStatus>[3]>(request);
    const result = await updateProjectWorkflowStatus(
      gate.auth.companyUuid,
      projectUuid,
      statusUuid,
      body,
      { actorType: gate.auth.type, actorUuid: gate.auth.actorUuid },
    );
    return success(result);
  },
);

export const DELETE = withErrorHandler<{ uuid: string; statusUuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const { uuid: projectUuid, statusUuid } = await context.params;
    const gate = await requireWorkflowEditor(request, projectUuid);
    if ("error" in gate) return gate.error;
    let body: { migrationTargetStatusUuid?: string | null } = {};
    try {
      body = await request.json();
    } catch {
      // DELETE bodies are optional; migration may also be supplied as a query param.
    }
    const queryTarget = new URL(request.url).searchParams.get("migrationTargetStatusUuid");
    const result = await deleteProjectWorkflowStatus(
      gate.auth.companyUuid,
      projectUuid,
      statusUuid,
      { migrationTargetStatusUuid: body.migrationTargetStatusUuid ?? queryTarget },
      { actorType: gate.auth.type, actorUuid: gate.auth.actorUuid },
    );
    return success(result);
  },
);
