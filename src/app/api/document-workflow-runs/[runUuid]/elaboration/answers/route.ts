// POST /api/document-workflow-runs/[runUuid]/elaboration/answers — submit answers.
// Shares the service-layer transaction with the atomic auto-resume (clarifying -> surveying).

import { NextRequest } from "next/server";
import { withErrorHandler, parseBody } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext, checkAgentPermission } from "@/lib/auth";
import { requireEntityAccess } from "@/services/project-access.service";
import { answerDocumentWorkflowElaboration } from "@/services/document-workflow.service";

type RouteContext = { params: Promise<{ runUuid: string }> };

export const POST = withErrorHandler<{ runUuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    const denied = checkAgentPermission(auth, "document:write");
    if (denied) return denied;

    const { runUuid } = await context.params;
    await requireEntityAccess(auth, "document_workflow_run", runUuid, "editor");

    const body = await parseBody<{
      roundUuid?: string;
      answers?: Array<{ questionId: string; selectedOptionId: string | null; customText: string | null }>;
    }>(request);

    if (!Array.isArray(body.answers) || body.answers.length === 0) {
      return errors.validationError({ answers: "answers must be a non-empty array" });
    }
    for (const answer of body.answers) {
      if (!answer || typeof answer.questionId !== "string") {
        return errors.validationError({ answers: "Each answer requires a questionId" });
      }
    }

    const round = await answerDocumentWorkflowElaboration({
      companyUuid: auth.companyUuid,
      runUuid,
      roundUuid: body.roundUuid,
      actorUuid: auth.actorUuid,
      actorType: auth.type,
      answers: body.answers,
    });
    return success(round);
  }
);
