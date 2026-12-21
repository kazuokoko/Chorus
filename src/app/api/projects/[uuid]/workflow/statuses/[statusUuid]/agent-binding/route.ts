// src/app/api/projects/[uuid]/workflow/statuses/[statusUuid]/agent-binding/route.ts
// Project-scoped workflow status agent binding mutations.

import type { NextRequest, NextResponse } from "next/server";
import type { AuthContext } from "@/types/auth";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext, isUser } from "@/lib/auth";
import { requireProjectAccess } from "@/services/project-access.service";
import { deleteProjectWorkflowStatusBinding, upsertProjectWorkflowStatusBinding } from "@/services/workflow.service";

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

export const PUT = withErrorHandler<{ uuid: string; statusUuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const { uuid: projectUuid, statusUuid } = await context.params;
    const gate = await requireWorkflowEditor(request, projectUuid);
    if ("error" in gate) return gate.error;
    const body = await parseBody<Parameters<typeof upsertProjectWorkflowStatusBinding>[3]>(request);
    const result = await upsertProjectWorkflowStatusBinding(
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
    const result = await deleteProjectWorkflowStatusBinding(
      gate.auth.companyUuid,
      projectUuid,
      statusUuid,
      { actorType: gate.auth.type, actorUuid: gate.auth.actorUuid },
    );
    return success(result);
  },
);
