// POST /api/document-workflow-runs/[runUuid]/survey/request-changes — human gate.

import { NextRequest } from "next/server";
import { withErrorHandler, parseBody } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext, isAgent } from "@/lib/auth";
import { requireEntityAccess } from "@/services/project-access.service";
import { requestDocumentSurveyChanges } from "@/services/document-workflow.service";

type RouteContext = { params: Promise<{ runUuid: string }> };

export const POST = withErrorHandler<{ runUuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    if (isAgent(auth)) {
      return errors.forbidden("Only a human editor/admin can request survey changes");
    }

    const { runUuid } = await context.params;
    await requireEntityAccess(auth, "document_workflow_run", runUuid, "editor");

    const body = await parseBody<{ note?: string; comment?: string; reviewNote?: string }>(request);
    const note = (body.note ?? body.comment ?? body.reviewNote ?? "").trim();
    if (!note) return errors.validationError({ note: "A note is required when requesting changes" });

    const run = await requestDocumentSurveyChanges({
      companyUuid: auth.companyUuid,
      runUuid,
      actorUuid: auth.actorUuid,
      actorType: auth.type,
      note,
    });
    return success(run);
  }
);
