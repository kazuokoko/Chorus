// GET /api/projects/[projectUuid]/documents/[documentUuid]/workflow-runs/current
// Active or latest workflow run detail for a document (with review snapshots).

import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext, checkAgentPermission } from "@/lib/auth";
import { requireEntityAccess, requireProjectAccess } from "@/services/project-access.service";
import { getCurrentDocumentWorkflowRun } from "@/services/document-workflow.service";

type RouteContext = { params: Promise<{ projectUuid: string; documentUuid: string }> };

export const GET = withErrorHandler<{ projectUuid: string; documentUuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    const denied = checkAgentPermission(auth, "document:read");
    if (denied) return denied;

    const { projectUuid, documentUuid } = await context.params;
    await requireProjectAccess(auth, projectUuid, "viewer");
    await requireEntityAccess(auth, "document", documentUuid, "viewer");

    const run = await getCurrentDocumentWorkflowRun({
      companyUuid: auth.companyUuid,
      projectUuid,
      documentUuid,
    });
    return success(run);
  }
);
