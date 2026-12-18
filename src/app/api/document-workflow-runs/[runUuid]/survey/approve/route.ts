// POST /api/document-workflow-runs/[runUuid]/survey/approve — human gate.

import { NextRequest } from "next/server";
import { withErrorHandler, parseBody } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext, isAgent } from "@/lib/auth";
import { requireEntityAccess } from "@/services/project-access.service";
import { approveDocumentSurvey } from "@/services/document-workflow.service";

type RouteContext = { params: Promise<{ runUuid: string }> };

export const POST = withErrorHandler<{ runUuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    if (isAgent(auth)) {
      return errors.forbidden("Only a human editor/admin can approve the survey");
    }

    const { runUuid } = await context.params;
    await requireEntityAccess(auth, "document_workflow_run", runUuid, "editor");

    const body = await parseBody<{ note?: string; reviewNote?: string }>(request).catch(() => ({} as { note?: string; reviewNote?: string }));
    const run = await approveDocumentSurvey({
      companyUuid: auth.companyUuid,
      runUuid,
      actorUuid: auth.actorUuid,
      actorType: auth.type,
      note: body.note ?? body.reviewNote ?? null,
    });
    return success(run);
  }
);
