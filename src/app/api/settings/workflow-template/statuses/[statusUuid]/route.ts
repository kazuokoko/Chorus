// src/app/api/settings/workflow-template/statuses/[statusUuid]/route.ts
// DELETE /api/settings/workflow-template/statuses/[statusUuid]
// Delete a template status. Unused statuses delete directly; in-use statuses
// require ?migrationTargetUuid= (or JSON body migrationTargetUuid) and the
// migration is applied across all affected inheriting projects with audited
// before/after state.

import type { NextRequest } from "next/server";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { success } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { deleteTemplateStatus } from "@/services/workflow-template.service";
import { mapTemplateServiceError, requireTemplateMutationActor } from "../../shared";

type RouteContext = { params: Promise<{ statusUuid: string }> };

export const DELETE = withErrorHandler<{ statusUuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    const { auth: actor, denied } = requireTemplateMutationActor(auth);
    if (!actor) return denied;

    const { statusUuid } = await context.params;
    const url = new URL(request.url);
    let migrationTargetUuid = url.searchParams.get("migrationTargetUuid");
    if (!migrationTargetUuid && request.headers.get("content-type")?.includes("application/json")) {
      // Malformed JSON must surface the normal 400 bad-body contract from
      // parseBody rather than silently degrading to "no migration target"
      // (which could block or misroute an in-use deletion).
      const body = await parseBody<{ migrationTargetUuid?: string }>(request);
      migrationTargetUuid = body.migrationTargetUuid ?? null;
    }

    try {
      const result = await deleteTemplateStatus(
        actor.companyUuid,
        statusUuid,
        { migrationTargetUuid: migrationTargetUuid ?? null },
        { actorType: actor.type, actorUuid: actor.actorUuid },
      );
      return success(result);
    } catch (error) {
      mapTemplateServiceError(error);
    }
  },
);
