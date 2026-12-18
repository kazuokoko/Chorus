// GET /api/document-workflow-runs/[runUuid]/elaboration — rounds/questions/answers.

import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext, checkAgentPermission } from "@/lib/auth";
import { requireEntityAccess } from "@/services/project-access.service";
import { getDocumentWorkflowElaboration } from "@/services/document-workflow.service";

type RouteContext = { params: Promise<{ runUuid: string }> };

export const GET = withErrorHandler<{ runUuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    const denied = checkAgentPermission(auth, "document:read");
    if (denied) return denied;

    const { runUuid } = await context.params;
    await requireEntityAccess(auth, "document_workflow_run", runUuid, "viewer");

    const result = await getDocumentWorkflowElaboration({ companyUuid: auth.companyUuid, runUuid });
    return success(result);
  }
);
