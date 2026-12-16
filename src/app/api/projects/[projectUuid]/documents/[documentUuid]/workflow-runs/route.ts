// POST /api/projects/[projectUuid]/documents/[documentUuid]/workflow-runs
// Start a document-first workflow run for a document.

import { NextRequest } from "next/server";
import { withErrorHandler, parseBody } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext, checkAgentPermission } from "@/lib/auth";
import { requireEntityAccess, requireProjectAccess } from "@/services/project-access.service";
import { startDocumentWorkflow } from "@/services/document-workflow.service";

type RouteContext = { params: Promise<{ projectUuid: string; documentUuid: string }> };

export const POST = withErrorHandler<{ projectUuid: string; documentUuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    const denied = checkAgentPermission(auth, "document:write");
    if (denied) return denied;

    const { projectUuid, documentUuid } = await context.params;
    await requireProjectAccess(auth, projectUuid, "editor");
    await requireEntityAccess(auth, "document", documentUuid, "editor");

    const body = await parseBody<{
      surveyScope?: string;
      assigneeType?: string;
      assigneeUuid?: string;
      repoScanConfig?: Record<string, unknown> | null;
    }>(request);

    if (!body.surveyScope || !["document_only", "document_and_code"].includes(body.surveyScope)) {
      return errors.validationError({ surveyScope: "surveyScope must be document_only or document_and_code" });
    }
    if (!body.assigneeType || !["agent", "agent_instance"].includes(body.assigneeType)) {
      return errors.validationError({ assigneeType: "assigneeType must be agent or agent_instance; v1 does not accept user assignees" });
    }
    if (!body.assigneeUuid || typeof body.assigneeUuid !== "string") {
      return errors.validationError({ assigneeUuid: "assigneeUuid is required" });
    }

    const run = await startDocumentWorkflow({
      companyUuid: auth.companyUuid,
      projectUuid,
      documentUuid,
      surveyScope: body.surveyScope,
      assigneeType: body.assigneeType,
      assigneeUuid: body.assigneeUuid,
      repoScanConfig: body.repoScanConfig ?? null,
      auth,
      actorUserUuid: auth.type === "user" ? auth.actorUuid : (auth.ownerUuid ?? null),
      createdByType: auth.type,
      createdByUuid: auth.actorUuid,
    });
    return success(run);
  }
);
