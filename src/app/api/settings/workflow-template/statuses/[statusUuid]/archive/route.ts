// src/app/api/settings/workflow-template/statuses/[statusUuid]/archive/route.ts
// POST /api/settings/workflow-template/statuses/[statusUuid]/archive
// Archive a template status with optional migration target across inheriting
// projects. Blocked with 409 while in use unless the target is supplied.

import type { NextRequest } from "next/server";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { success } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { archiveTemplateStatus } from "@/services/workflow-template.service";
import { mapTemplateServiceError, requireTemplateMutationActor } from "../../../shared";

type RouteContext = { params: Promise<{ statusUuid: string }> };

export const POST = withErrorHandler<{ statusUuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    const { auth: actor, denied } = requireTemplateMutationActor(auth);
    if (!actor) return denied;

    const { statusUuid } = await context.params;
    let migrationTargetUuid: string | null = null;
    if (request.headers.get("content-type")?.includes("application/json")) {
      // Malformed JSON must surface the normal 400 bad-body contract from
      // parseBody rather than silently degrading to "no migration target".
      const body = await parseBody<{ migrationTargetUuid?: string }>(request);
      migrationTargetUuid = body.migrationTargetUuid ?? null;
    }

    try {
      const result = await archiveTemplateStatus(
        actor.companyUuid,
        statusUuid,
        { migrationTargetUuid },
        { actorType: actor.type, actorUuid: actor.actorUuid },
      );
      return success(result);
    } catch (error) {
      mapTemplateServiceError(error);
    }
  },
);
