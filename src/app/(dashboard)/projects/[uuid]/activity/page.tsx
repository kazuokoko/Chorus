// src/app/(dashboard)/projects/[uuid]/activity/page.tsx
// Server Component - UUID obtained from URL

import { getTranslations } from "next-intl/server";
import { Card } from "@/components/ui/card";
import { Monitor, Settings } from "lucide-react";
import { UserIdentityAvatar as UserAvatar } from "@/components/user-identity-avatar";
import { FormattedDateTime } from "@/components/formatted-date-time";
import * as activityService from "@/services/activity.service";
import type { ActivityFilterOptions } from "@/services/activity.service";
import { requireProjectPageAccess } from "../access-guard";
import { prisma } from "@/lib/prisma";
import logger from "@/lib/logger";
import { batchResolveActorIdentities } from "@/lib/uuid-resolver";
import { AnimatedEmptyState } from "@/components/animated-empty-state";
import {
  ACTIVITY_ACTION_LABEL_KEYS,
  getActivityActionColor,
  getActivityActionLabelKey,
} from "@/lib/activity-action-labels";
import {
  ACTIVITY_PAGE_SIZE,
  parseActivityPageParams,
  toActivitySearchParamsString,
  type ActivitySearchParams,
} from "@/lib/activity-page-params";
import {
  ActivityFilters,
  type ActivityFilterLabels,
} from "./activity-filters";
import {
  ActivityPagination,
  type ActivityPaginationLabels,
} from "./activity-pagination";

interface ActivityWithActor {
  uuid: string;
  targetType: string;
  targetUuid: string;
  action: string;
  value: unknown;
  createdAt: Date;
  actorName: string;
  actorType: string;
  actorUuid: string | null;
  avatarSeed?: string | null;
  isAgent: boolean;
}

const entityTypeConfig: Record<string, { i18nKey: string; color: string }> = {
  idea: { i18nKey: "activity.entityIdea", color: "bg-[#FFF3E0] dark:bg-[#3a2a12] text-[#E65100] dark:text-[#F0A050]" },
  proposal: { i18nKey: "activity.entityProposal", color: "bg-[#F3E5F5] dark:bg-[#281630] text-[#7B1FA2] dark:text-[#C98FE0]" },
  task: { i18nKey: "activity.entityTask", color: "bg-[#E3F2FD] dark:bg-[#13253a] text-[#1976D2] dark:text-[#5AA9F0]" },
  document: { i18nKey: "activity.entityDocument", color: "bg-[#E8F5E9] dark:bg-[#14281a] text-[#5A9E6F] dark:text-[#6FD19A]" },
  project: { i18nKey: "activity.entityProject", color: "bg-[#FFF3E0] dark:bg-[#3a2a12] text-[#E65100] dark:text-[#F0A050]" },
  document_workflow_run: { i18nKey: "activity.entityDocumentWorkflowRun", color: "bg-[#F3E5F5] dark:bg-[#281630] text-[#7B1FA2] dark:text-[#C98FE0]" },
};

const EMPTY_FILTER_OPTIONS: ActivityFilterOptions = {
  actors: [],
  actions: [],
  entities: [],
};

function formatRelativeOrNull(date: Date, t: Awaited<ReturnType<typeof getTranslations>>): string | null {
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);

  if (minutes < 1) return t("time.justNow");
  if (minutes < 60) return t("time.minutesAgo", { minutes });
  if (hours < 24) return t("time.hoursAgo", { hours });
  if (days < 7) return t("time.daysAgo", { days });
  return null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function groupByDate(activities: ActivityWithActor[], t: any): Record<string, ActivityWithActor[]> {
  const groups: Record<string, ActivityWithActor[]> = {};

  activities.forEach((activity) => {
    const date = new Date(activity.createdAt);
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);

    let key: string;
    if (date.toDateString() === today.toDateString()) {
      key = t("time.today");
    } else if (date.toDateString() === yesterday.toDateString()) {
      key = t("time.yesterday");
    } else {
      key = date.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
    }

    if (!groups[key]) {
      groups[key] = [];
    }
    groups[key].push(activity);
  });

  return groups;
}

interface PageProps {
  params: Promise<{ uuid: string }>;
  searchParams?: Promise<ActivitySearchParams>;
}

export default async function ActivityPage({ params, searchParams }: PageProps) {
  const { uuid: projectUuid } = await params;
  const rawSearchParams = searchParams ? await searchParams : {};
  const parsedParams = parseActivityPageParams(rawSearchParams);
  const searchParamsString = toActivitySearchParamsString(rawSearchParams);
  const t = await getTranslations();

  // Access gate: unauthenticated → /login, no project access → 404
  const { auth } = await requireProjectPageAccess(projectUuid);

  const baseListParams = {
    companyUuid: auth.companyUuid,
    projectUuid,
    targetType: parsedParams.filters.targetType,
    targetUuid: parsedParams.filters.targetUuid,
    actorType: parsedParams.filters.actorType,
    actorUuid: parsedParams.filters.actorUuid,
    action: parsedParams.filters.action,
    fromDate: parsedParams.fromDate,
    toDateExclusive: parsedParams.toDateExclusive,
  };

  // Filter options are scoped by the service to this company + project.
  let optionsPromise: Promise<ActivityFilterOptions> = Promise.resolve(
    EMPTY_FILTER_OPTIONS,
  );
  try {
    const loadOptions = activityService.getActivityFilterOptions;
    if (typeof loadOptions === "function") {
      optionsPromise = loadOptions({
        companyUuid: auth.companyUuid,
        projectUuid,
        targetType: parsedParams.filters.targetType,
        entityLimit: 100,
      }).catch((error) => {
        logger.error(
          { err: error, projectUuid, targetType: parsedParams.filters.targetType },
          "Failed to load activity filter options",
        );
        return EMPTY_FILTER_OPTIONS;
      });
    }
  } catch (error) {
    // Test doubles or partial mocks may not expose the filter-options loader.
    logger.error(
      { err: error, projectUuid },
      "Failed to initialize activity filter options loader",
    );
  }

  const [filterOptions, initialResult] = await Promise.all([
    optionsPromise,
    activityService.listActivities({
      ...baseListParams,
      skip: (parsedParams.page - 1) * ACTIVITY_PAGE_SIZE,
      take: ACTIVITY_PAGE_SIZE,
    }),
  ]);

  let total =
    typeof initialResult.total === "number" && Number.isFinite(initialResult.total)
      ? initialResult.total
      : initialResult.activities.length;
  const totalPages = Math.max(1, Math.ceil(total / ACTIVITY_PAGE_SIZE));
  let currentPage = parsedParams.page;
  let result = initialResult;

  if (currentPage > totalPages) {
    currentPage = totalPages;
    result = await activityService.listActivities({
      ...baseListParams,
      skip: (currentPage - 1) * ACTIVITY_PAGE_SIZE,
      take: ACTIVITY_PAGE_SIZE,
    });
    total =
      typeof result.total === "number" && Number.isFinite(result.total)
        ? result.total
        : total;
  }

  const rawActivities = result.activities;

  // Get Actor information
  const userUuids = [...new Set(rawActivities.filter((activity) => activity.actorType === "user").map((activity) => activity.actorUuid))];
  const agentUuids = [...new Set(rawActivities.filter((activity) => activity.actorType === "agent").map((activity) => activity.actorUuid))];

  const [users, agents, adminIdentities] = await Promise.all([
    prisma.user.findMany({
      where: { uuid: { in: userUuids }, companyUuid: auth.companyUuid },
      select: { uuid: true, name: true, avatarSeed: true },
    }),
    prisma.agent.findMany({
      where: { uuid: { in: agentUuids }, companyUuid: auth.companyUuid },
      select: { uuid: true, name: true },
    }),
    batchResolveActorIdentities(auth.companyUuid, rawActivities
      .filter((activity) => activity.actorType === "super_admin")
      .map((activity) => ({ type: activity.actorType, uuid: activity.actorUuid }))),
  ]);

  const userMap = new Map(users.map((u) => [u.uuid, { uuid: u.uuid, name: u.name || t("common.unknown"), avatarSeed: u.avatarSeed, isAgent: false }]));
  const agentMap = new Map(agents.map((a) => [a.uuid, { uuid: a.uuid, name: a.name, avatarSeed: null, isAgent: true }]));
  const adminMap = new Map([...adminIdentities.values()].map((actor) => [actor.uuid, { ...actor, isAgent: false }]));

  // Format Activities
  const activities: ActivityWithActor[] = rawActivities.map((activity) => {
    const resolvedActor = activity.actorType === "user"
      ? userMap.get(activity.actorUuid)
      : activity.actorType === "agent"
        ? agentMap.get(activity.actorUuid)
        : activity.actorType === "super_admin"
          ? adminMap.get(activity.actorUuid)
          : undefined;
    const actor = resolvedActor ?? { uuid: null, name: t("common.system"), avatarSeed: null, isAgent: false };

    return {
      uuid: activity.uuid,
      actorType: activity.actorType,
      targetType: activity.targetType,
      targetUuid: activity.targetUuid,
      action: activity.action,
      value: activity.value,
      createdAt: activity.createdAt,
      actorName: actor.name,
      actorUuid: actor.uuid,
      avatarSeed: actor.avatarSeed,
      isAgent: actor.isAgent,
    };
  });

  const groupedActivities = groupByDate(activities, t);

  const filterLabels: ActivityFilterLabels = {
    title: t("activity.filters.title"),
    actor: t("activity.filters.actor"),
    allActors: t("activity.filters.allActors"),
    entityType: t("activity.filters.entityType"),
    allEntityTypes: t("activity.filters.allEntityTypes"),
    entity: t("activity.filters.entity"),
    allEntities: t("activity.filters.allEntities"),
    entityDisabled: t("activity.filters.entityDisabled"),
    searchEntities: t("activity.filters.searchEntities"),
    action: t("activity.filters.action"),
    allActions: t("activity.filters.allActions"),
    fromDate: t("activity.filters.fromDate"),
    toDate: t("activity.filters.toDate"),
    reset: t("activity.filters.reset"),
    noOptions: t("activity.filters.noOptions"),
    entitySearchError: t("activity.filters.entitySearchError"),
    invalidDateRange: t("activity.filters.invalidDateRange"),
  };

  const entityTypeLabels: Record<string, string> = Object.fromEntries(
    Object.entries(entityTypeConfig).map(([type, config]) => [
      type,
      t(config.i18nKey),
    ]),
  );

  const actionLabels: Record<string, string> = Object.fromEntries(
    Object.entries(ACTIVITY_ACTION_LABEL_KEYS).map(([action, key]) => [
      action,
      t(key),
    ]),
  );

  const paginationLabels: ActivityPaginationLabels = {
    previous: t("activity.pagination.previous"),
    next: t("activity.pagination.next"),
    pageOf: t("activity.pagination.pageOf", {
      page: currentPage,
      totalPages,
    }),
    totalActivities: t("activity.pagination.totalActivities", { count: total }),
  };

  const basePath = `/projects/${projectUuid}/activity`;

  return (
    <div className="p-4 md:p-8">
      {/* Header */}
      <div className="mb-6">
        <h1 className="text-2xl font-semibold text-foreground">{t("activity.title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("activity.subtitle")}</p>
      </div>

      <ActivityFilters
        projectUuid={projectUuid}
        basePath={basePath}
        searchParamsString={searchParamsString}
        filters={parsedParams.filters}
        dateInvalidRange={parsedParams.dateInvalid}
        initialOptions={filterOptions}
        labels={filterLabels}
        entityTypeLabels={entityTypeLabels}
        actionLabels={actionLabels}
      />

      {/* Activity Feed */}
      {activities.length === 0 ? (
        <AnimatedEmptyState>
          <Card className="flex flex-col items-center justify-center p-12 text-center border-border">
            <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-secondary">
              <Monitor className="h-8 w-8 text-muted-foreground" />
            </div>
            <h3 className="mb-2 text-lg font-medium text-foreground">{t("activity.noActivity")}</h3>
            <p className="max-w-sm text-sm text-muted-foreground">{t("activity.noActivityDesc")}</p>
          </Card>
        </AnimatedEmptyState>
      ) : (
        <div className="space-y-8">
          {Object.entries(groupedActivities).map(([dateLabel, items]) => (
            <div key={dateLabel}>
              <h3 className="mb-4 text-sm font-medium text-muted-foreground">{dateLabel}</h3>
              <div className="space-y-3">
                {items.map((activity, index) => {
                  const actionKey = getActivityActionLabelKey(activity.action);
                  const actionLabel = actionKey
                    ? t(actionKey)
                    : t("activity.actionOther");
                  const actionColor = getActivityActionColor(activity.action);
                  const entityConf = entityTypeConfig[activity.targetType] || entityTypeConfig.project;

                  return (
                    <Card key={activity.uuid} className="flex items-start gap-4 border-border p-4" style={{ animation: `fade-in-up 0.2s ease-out ${index * 0.04}s both` }}>
                      <div className={`mt-0.5 flex h-8 w-8 items-center justify-center rounded-full ${activity.isAgent ? "bg-[#E3F2FD] dark:bg-[#13253a]" : "bg-secondary"}`}>
                        {activity.isAgent ? (
                          <Monitor className="h-4 w-4 text-[#1976D2] dark:text-[#5AA9F0]" />
                        ) : activity.actorType === "user" && activity.actorUuid ? (
                          <UserAvatar userUuid={activity.actorUuid} name={activity.actorName} avatarSeed={activity.avatarSeed} size={32} decorative />
                        ) : (
                          <Settings className="h-4 w-4 text-muted-foreground" aria-hidden />
                        )}
                      </div>

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 text-sm">
                          <span className="font-medium text-foreground">{activity.actorName}</span>
                          <span className={actionColor} title={actionKey ? undefined : activity.action}>
                            {actionLabel}
                          </span>
                          <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${entityConf.color}`}>
                            {t(entityConf.i18nKey)}
                          </span>
                        </div>
                        {activity.value && typeof activity.value === "object" && "title" in (activity.value as object) ? (
                          <p className="mt-1 text-sm text-muted-foreground truncate">
                            {String((activity.value as { title: string }).title)}
                          </p>
                        ) : null}
                      </div>

                      <div className="text-xs text-muted-foreground whitespace-nowrap">
                        {formatRelativeOrNull(activity.createdAt, t) ?? <FormattedDateTime date={activity.createdAt} />}
                      </div>
                    </Card>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {total > 0 ? (
        <ActivityPagination
          basePath={basePath}
          searchParamsString={searchParamsString}
          page={currentPage}
          totalPages={totalPages}
          labels={paginationLabels}
        />
      ) : null}
    </div>
  );
}
