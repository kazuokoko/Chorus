// src/app/api/projects/[uuid]/activity/route.ts
// Activity API - Project Activity Stream (ARCHITECTURE.md §4.2)
// UUID-Based Architecture: All operations use UUIDs

import { NextRequest } from "next/server";
import { withErrorHandler, parsePagination } from "@/lib/api-handler";
import { paginated, errors } from "@/lib/api-response";
import { getAuthContext, checkAgentPermission } from "@/lib/auth";
import { requireProjectAccess } from "@/services/project-access.service";
import { batchResolveActorIdentities } from "@/lib/uuid-resolver";
import { listActivities } from "@/services/activity.service";
import {
  isActivityTargetType,
  parseActivityDateRange,
} from "@/lib/activity-filters";

type RouteContext = { params: Promise<{ uuid: string }> };

// GET /api/projects/[uuid]/activity - Project Activity Stream
export const GET = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) {
      return errors.unauthorized();
    }
    const denied = checkAgentPermission(auth, "project:read");
    if (denied) return denied;

    const { uuid: projectUuid } = await context.params;
    const { page, pageSize, skip, take } = parsePagination(request);

    const searchParams = request.nextUrl.searchParams;
    const value = (key: string) => {
      const raw = searchParams.get(key)?.trim();
      return raw ? raw : undefined;
    };

    const targetTypeParam = value("targetType");
    if (targetTypeParam && !isActivityTargetType(targetTypeParam)) {
      return errors.badRequest("Invalid targetType");
    }
    const targetType = targetTypeParam && isActivityTargetType(targetTypeParam)
      ? targetTypeParam
      : undefined;
    const dateRange = parseActivityDateRange(value("from"), value("to"));
    if (!dateRange.ok) {
      return errors.badRequest(dateRange.error);
    }

    // Project access (404 when not visible to the caller)
    const project = await requireProjectAccess(auth, projectUuid, "viewer");

    const { activities, total } = await listActivities({
      companyUuid: auth.companyUuid,
      projectUuid: project.uuid,
      skip,
      take,
      targetType,
      targetUuid: value("targetUuid"),
      actorType: value("actorType"),
      actorUuid: value("actorUuid"),
      action: value("action"),
      fromDate: dateRange.fromDate,
      toDateExclusive: dateRange.toDateExclusive,
    });

    const identities = await batchResolveActorIdentities(
      auth.companyUuid,
      activities
        .filter((activity) => activity.actorType === "user")
        .map((activity) => ({ type: activity.actorType, uuid: activity.actorUuid })),
    );

    const data = activities.map((a) => ({
      uuid: a.uuid,
      targetType: a.targetType,
      targetUuid: a.targetUuid,
      actor: {
        type: a.actorType,
        uuid: a.actorUuid,
        ...(a.actorType === "user"
          ? { avatarSeed: identities.get(`user:${a.actorUuid}`)?.avatarSeed ?? null }
          : {}),
      },
      action: a.action,
      value: a.value,
      createdAt: a.createdAt.toISOString(),
    }));

    return paginated(data, page, pageSize, total);
  }
);
