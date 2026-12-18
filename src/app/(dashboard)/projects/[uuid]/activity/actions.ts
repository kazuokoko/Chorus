"use server";

import { getServerAuthContext } from "@/lib/auth-server";
import { denyUnlessProjectAccess } from "@/lib/project-access-action";
import logger from "@/lib/logger";
import {
  getActivityFilterOptions,
  type ActivityFilterOptions,
} from "@/services/activity.service";
import { isActivityTargetType } from "@/lib/activity-filters";

export type GetActivityFilterOptionsResult =
  | { success: true; data: ActivityFilterOptions }
  | { success: false; error: string };

export interface GetActivityFilterOptionsActionParams {
  targetType?: string;
  search?: string;
  actorLimit?: number;
  actionLimit?: number;
  entityLimit?: number;
}

/**
 * Server action exposing scoped filter options for the Project Activity page.
 * Server action trả filter-options đã scope cho Project Activity page.
 *
 * @param projectUuid Project UUID from the route. / UUID project từ URL.
 * @param params Optional targetType, shared search text (entity title/UUID,
 *               action substring, actor name), and result limits.
 *               targetType, từ khoá search dùng chung và giới hạn kết quả.
 * @returns `{ success: true, data }` hoặc `{ success: false, error }`.
 *          Success payload or a user-safe error.
 */
export async function getActivityFilterOptionsAction(
  projectUuid: string,
  params: GetActivityFilterOptionsActionParams = {},
): Promise<GetActivityFilterOptionsResult> {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }

  const denied = await denyUnlessProjectAccess(auth, projectUuid, "viewer");
  if (denied) return denied;

  if (params.targetType && !isActivityTargetType(params.targetType)) {
    return { success: false, error: "Invalid targetType" };
  }
  const targetType =
    params.targetType && isActivityTargetType(params.targetType)
      ? params.targetType
      : undefined;

  try {
    const data = await getActivityFilterOptions({
      companyUuid: auth.companyUuid,
      projectUuid,
      targetType,
      search: params.search,
      actorLimit: params.actorLimit,
      actionLimit: params.actionLimit,
      entityLimit: params.entityLimit,
    });
    return { success: true, data };
  } catch (error) {
    logger.error({ err: error }, "Failed to get activity filter options");
    return { success: false, error: "Failed to get activity filter options" };
  }
}
