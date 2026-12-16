// GET /api/document-workflow-runs/[runUuid] — run detail with survey artifacts
// and input/normalized DocumentVersion snapshot content/metadata.

import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext, checkAgentPermission } from "@/lib/auth";
import { requireEntityAccess } from "@/services/project-access.service";
import { getDocumentWorkflowRun } from "@/services/document-workflow.service";

type RouteContext = { params: Promise<{ runUuid: string }> };

export const GET = withErrorHandler<{ runUuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    const denied = checkAgentPermission(auth, "document:read");
    if (denied) return denied;

    const { runUuid } = await context.params;
    await requireEntityAccess(auth, "document_workflow_run", runUuid, "viewer");

    const run = await getDocumentWorkflowRun({ companyUuid: auth.companyUuid, runUuid });
    if (!run) return errors.notFound("Document workflow run");
    return success(run);
  }
);
