// POST /api/document-workflow-runs/[runUuid]/cancel — cancel a non-terminal run.

import { NextRequest } from "next/server";
import { withErrorHandler, parseBody } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext, checkAgentPermission } from "@/lib/auth";
import { requireEntityAccess } from "@/services/project-access.service";
import { cancelDocumentWorkflowRun } from "@/services/document-workflow.service";

type RouteContext = { params: Promise<{ runUuid: string }> };

export const POST = withErrorHandler<{ runUuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    const denied = checkAgentPermission(auth, "document:write");
    if (denied) return denied;

    const { runUuid } = await context.params;
    await requireEntityAccess(auth, "document_workflow_run", runUuid, "editor");

    const body = await parseBody<{ reason?: string; confirm?: boolean }>(request).catch(() => ({} as { reason?: string; confirm?: boolean }));
    const run = await cancelDocumentWorkflowRun({
      companyUuid: auth.companyUuid,
      runUuid,
      actorUuid: auth.actorUuid,
      actorType: auth.type,
      reason: body.reason ?? null,
      confirm: body.confirm === true,
    });
    return success(run);
  }
);
