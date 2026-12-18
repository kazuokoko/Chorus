// src/app/api/projects/[uuid]/activity/options/route.ts
// Project Activity filter-options contract (actors, actions, entities).
// Scoped to the authenticated company + authorized project.

import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext, checkAgentPermission } from "@/lib/auth";
import { requireProjectAccess } from "@/services/project-access.service";
import { getActivityFilterOptions } from "@/services/activity.service";
import { isActivityTargetType } from "@/lib/activity-filters";

type RouteContext = { params: Promise<{ uuid: string }> };

/**
 * GET /api/projects/[uuid]/activity/options
 * Query params: targetType, search (or q), actorLimit, actionLimit, entityLimit.
 * `search` is one shared term: entity title/UUID, action substring, and actor name.
 */
export const GET = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) {
      return errors.unauthorized();
    }
    const denied = checkAgentPermission(auth, "project:read");
    if (denied) return denied;

    const { uuid: projectUuid } = await context.params;

    // Project access (404 when not visible to the caller)
    const project = await requireProjectAccess(auth, projectUuid, "viewer");

    const searchParams = request.nextUrl.searchParams;
    const targetTypeParam = searchParams.get("targetType")?.trim() || undefined;
    if (targetTypeParam && !isActivityTargetType(targetTypeParam)) {
      return errors.badRequest("Invalid targetType");
    }
    const targetType = targetTypeParam && isActivityTargetType(targetTypeParam)
      ? targetTypeParam
      : undefined;

    const search =
      searchParams.get("search")?.trim() ||
      searchParams.get("q")?.trim() ||
      undefined;

    const parseLimit = (key: string): number | undefined => {
      const raw = searchParams.get(key)?.trim();
      if (!raw) return undefined;
      const parsed = Number.parseInt(raw, 10);
      return Number.isFinite(parsed) ? parsed : undefined;
    };

    const options = await getActivityFilterOptions({
      companyUuid: auth.companyUuid,
      projectUuid: project.uuid,
      targetType,
      search,
      actorLimit: parseLimit("actorLimit"),
      actionLimit: parseLimit("actionLimit"),
      entityLimit: parseLimit("entityLimit"),
    });

    return success(options);
  },
);
