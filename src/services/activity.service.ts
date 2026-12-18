// src/services/activity.service.ts
// Activity Service Layer (ARCHITECTURE.md §3.1 Service Layer)
// UUID-Based Architecture: All operations use UUIDs

import { prisma } from "@/lib/prisma";
import { eventBus } from "@/lib/event-bus";
import { batchResolveActorIdentities } from "@/lib/uuid-resolver";
import { lockResearchProject } from "@/services/research-eligibility.service";
import {
  isActivityTargetType,
  type ActivityTargetType,
} from "@/lib/activity-filters";

export type TargetType = ActivityTargetType;

export interface ActivityListParams {
  companyUuid: string;
  projectUuid: string;
  skip: number;
  take: number;
  targetType?: TargetType;
  targetUuid?: string;
  actorType?: string;
  actorUuid?: string;
  action?: string;
  /** Inclusive lower bound for `createdAt`. / Cận dưới inclusive cho createdAt. */
  fromDate?: Date;
  /** Exclusive upper bound for `createdAt`. / Cận trên exclusive cho createdAt. */
  toDateExclusive?: Date;
}

// Where clause được build tập trung để list + count luôn dùng cùng filter set.
// Centralized where clause so list and count always share the exact filter set.
export interface ActivityWhereClause {
  companyUuid: string;
  projectUuid: string;
  targetType?: TargetType;
  targetUuid?: string;
  actorType?: string;
  actorUuid?: string;
  action?: string;
  createdAt?: {
    gte?: Date;
    lt?: Date;
  };
}

/**
 * Build where clause cho Activity query, luôn scope theo company + project.
 * Build the Activity query where clause, always scoped by company + project.
 *
 * @param params Các tham số filter của Activity list. / Activity list filter params.
 * @returns Where clause đã scope, dùng chung cho findMany và count.
 *          Scoped where clause shared by findMany and count.
 */
export function buildActivityWhere({
  companyUuid,
  projectUuid,
  targetType,
  targetUuid,
  actorType,
  actorUuid,
  action,
  fromDate,
  toDateExclusive,
}: ActivityListParams): ActivityWhereClause {
  const createdAt =
    fromDate || toDateExclusive
      ? {
          ...(fromDate ? { gte: fromDate } : {}),
          ...(toDateExclusive ? { lt: toDateExclusive } : {}),
        }
      : undefined;

  return {
    companyUuid,
    projectUuid,
    ...(targetType && { targetType }),
    ...(targetUuid && { targetUuid }),
    ...(actorType && { actorType }),
    ...(actorUuid && { actorUuid }),
    ...(action && { action }),
    ...(createdAt && { createdAt }),
  };
}

export interface ActivityActorOption {
  actorType: string;
  actorUuid: string;
  name: string;
  avatarSeed?: string | null;
}

export interface ActivityEntityOption {
  uuid: string;
  title: string;
}

export interface ActivityFilterOptions {
  actors: ActivityActorOption[];
  actions: string[];
  entities: ActivityEntityOption[];
}

export interface ActivityFilterOptionsParams {
  companyUuid: string;
  projectUuid: string;
  targetType?: TargetType;
  search?: string;
  actorLimit?: number;
  actionLimit?: number;
  entityLimit?: number;
}

export const ACTIVITY_FILTER_OPTIONS_DEFAULT_LIMIT = 100;
const ACTIVITY_FILTER_ACTOR_SCAN_LIMIT = 500;

/**
 * Chuẩn hoá giới hạn kết quả filter-options về khoảng an toàn [1, max].
 * Clamp a requested filter-options limit into a safe [1, max] range.
 *
 * @param value Giá trị limit truyền vào (có thể rỗng/sai). / Requested limit value.
 * @returns Limit hợp lệ. / Safe positive limit.
 */
function clampFilterLimit(value?: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return ACTIVITY_FILTER_OPTIONS_DEFAULT_LIMIT;
  }
  return Math.min(
    ACTIVITY_FILTER_OPTIONS_DEFAULT_LIMIT,
    Math.max(1, Math.trunc(value)),
  );
}

/**
 * Lấy danh sách entity options scoped theo company + project + targetType.
 * Fetch entity options scoped to company + project + target type.
 *
 * @param companyUuid Company scope. / Phạm vi company.
 * @param projectUuid Project scope. / Phạm vi project.
 * @param targetType Loại entity đang chọn. / Selected entity type.
 * @param search Từ khoá search theo title/name hoặc UUID (PRD §8). / Optional
 *               title/name or UUID search text (PRD §8).
 * @param limit Số kết quả tối đa. / Maximum number of options.
 * @returns Danh sách `{ uuid, title }` không vượt quá scope/limit.
 *          `{ uuid, title }` options confined to scope and limit.
 */
async function getActivityEntityOptions(
  companyUuid: string,
  projectUuid: string,
  targetType: TargetType | undefined,
  search: string | undefined,
  limit: number,
): Promise<ActivityEntityOption[]> {
  if (!targetType || !isActivityTargetType(targetType)) return [];

  // PRD §8: the entity picker matches on display title *or* UUID, so pasting an
  // id from an activity row still resolves to a selectable option.
  // PRD §8: ô chọn entity tìm theo title hoặc UUID để dán id vẫn chọn được.
  const titleFilter = search
    ? {
        OR: [
          { title: { contains: search, mode: "insensitive" as const } },
          { uuid: { contains: search, mode: "insensitive" as const } },
        ],
      }
    : {};

  switch (targetType) {
    case "project": {
      const project = await prisma.project.findFirst({
        where: {
          uuid: projectUuid,
          companyUuid,
          ...(search
            ? {
                OR: [
                  { name: { contains: search, mode: "insensitive" as const } },
                  { uuid: { contains: search, mode: "insensitive" as const } },
                ],
              }
            : {}),
        },
        select: { uuid: true, name: true },
      });
      return project ? [{ uuid: project.uuid, title: project.name }] : [];
    }
    case "idea": {
      const rows = await prisma.idea.findMany({
        where: { companyUuid, projectUuid, ...titleFilter },
        select: { uuid: true, title: true },
        orderBy: { title: "asc" },
        take: limit,
      });
      return rows.map((row) => ({ uuid: row.uuid, title: row.title }));
    }
    case "task": {
      const rows = await prisma.task.findMany({
        where: { companyUuid, projectUuid, ...titleFilter },
        select: { uuid: true, title: true },
        orderBy: { title: "asc" },
        take: limit,
      });
      return rows.map((row) => ({ uuid: row.uuid, title: row.title }));
    }
    case "proposal": {
      const rows = await prisma.proposal.findMany({
        where: { companyUuid, projectUuid, ...titleFilter },
        select: { uuid: true, title: true },
        orderBy: { title: "asc" },
        take: limit,
      });
      return rows.map((row) => ({ uuid: row.uuid, title: row.title }));
    }
    case "document": {
      const rows = await prisma.document.findMany({
        where: { companyUuid, projectUuid, ...titleFilter },
        select: { uuid: true, title: true },
        orderBy: { title: "asc" },
        take: limit,
      });
      return rows.map((row) => ({ uuid: row.uuid, title: row.title }));
    }
    case "document_workflow_run": {
      const contains = (value: string) => ({
        contains: value,
        mode: "insensitive" as const,
      });

      // Run options display the linked document title, so the shared search
      // also matches document title/UUID in addition to run/document UUIDs.
      // Option của run hiển thị title document liên kết nên search dùng chung
      // còn khớp title/UUID của document ngoài UUID của run/document.
      let matchedDocumentUuids: string[] | undefined;
      if (search) {
        const matchedDocuments = await prisma.document.findMany({
          where: {
            companyUuid,
            projectUuid,
            OR: [{ title: contains(search) }, { uuid: contains(search) }],
          },
          select: { uuid: true },
          take: limit,
        });
        matchedDocumentUuids = matchedDocuments.map((doc) => doc.uuid);
      }

      const rows = await prisma.documentWorkflowRun.findMany({
        where: {
          companyUuid,
          projectUuid,
          ...(search
            ? {
                OR: [
                  { uuid: contains(search) },
                  { documentUuid: contains(search) },
                  ...(matchedDocumentUuids && matchedDocumentUuids.length > 0
                    ? [{ documentUuid: { in: matchedDocumentUuids } }]
                    : []),
                ],
              }
            : {}),
        },
        select: { uuid: true, documentUuid: true },
        orderBy: { createdAt: "desc" },
        take: limit,
      });

      const documentUuids = [...new Set(rows.map((row) => row.documentUuid))];
      const documents = documentUuids.length
        ? await prisma.document.findMany({
            where: {
              companyUuid,
              projectUuid,
              uuid: { in: documentUuids },
            },
            select: { uuid: true, title: true },
          })
        : [];
      const titleByDocumentUuid = new Map(
        documents.map((doc) => [doc.uuid, doc.title]),
      );

      return rows.map((row) => ({
        uuid: row.uuid,
        title:
          titleByDocumentUuid.get(row.documentUuid) ??
          `Workflow run ${row.uuid.slice(0, 8)}`,
      }));
    }
  }
}

/**
 * Lấy filter-options contract cho Project Activity: distinct actors, distinct
 * actions và entity options theo targetType, tất cả scoped trong company/project.
 * Return the Project Activity filter-options contract: distinct actors, distinct
 * actions, and entity options for the selected targetType, all scoped to the
 * current company and project.
 *
 * Search contract / Hợp đồng search:
 * - `search` là **một** từ khoá dùng chung cho cả ba slice: entity (title hoặc
 *   UUID), action (contains) và tên actor sau khi resolve.
 * - `search` is a **single shared term** applied to all three slices: entities
 *   (title or UUID), actions (contains), and resolved actor names.
 * - Caller nào chỉ quan tâm entity (như Project Activity page) phải chỉ đọc
 *   `entities` từ response và giữ nguyên actor/action list đang có; response
 *   của lần search entity sẽ có actors/actions đã bị lọc theo cùng từ khoá.
 * - Callers that only search entities (the Project Activity page) must consume
 *   only `entities` and keep their current actor/action lists: the response of
 *   an entity search has its actor/action slices filtered by the same term.
 *
 * @param params Company/project scope, targetType, shared search và các limit
 *               tuỳ chọn. / Company/project scope, target type, shared search
 *               term, and optional per-slice limits.
 * @returns `{ actors, actions, entities }` đã resolve label và áp cap/search.
 *          Resolved, capped, and searched options.
 */
export async function getActivityFilterOptions({
  companyUuid,
  projectUuid,
  targetType,
  search,
  actorLimit,
  actionLimit,
  entityLimit,
}: ActivityFilterOptionsParams): Promise<ActivityFilterOptions> {
  const normalizedSearch = search?.trim();
  const actorCap = clampFilterLimit(actorLimit);
  const actionCap = clampFilterLimit(actionLimit);
  const entityCap = clampFilterLimit(entityLimit);

  const [actorRows, actionRows, entities] = await Promise.all([
    prisma.activity.findMany({
      where: { companyUuid, projectUuid },
      distinct: ["actorType", "actorUuid"],
      select: { actorType: true, actorUuid: true },
      orderBy: [{ actorType: "asc" }, { actorUuid: "asc" }],
      take: ACTIVITY_FILTER_ACTOR_SCAN_LIMIT,
    }),
    prisma.activity.findMany({
      where: {
        companyUuid,
        projectUuid,
        ...(normalizedSearch
          ? { action: { contains: normalizedSearch, mode: "insensitive" as const } }
          : {}),
      },
      distinct: ["action"],
      select: { action: true },
      orderBy: { action: "asc" },
      take: actionCap,
    }),
    getActivityEntityOptions(companyUuid, projectUuid, targetType, normalizedSearch, entityCap),
  ]);

  const identities = await batchResolveActorIdentities(
    companyUuid,
    actorRows.map((row) => ({ type: row.actorType, uuid: row.actorUuid })),
  );

  const searchLower = normalizedSearch?.toLowerCase();
  const actors = actorRows
    .map<ActivityActorOption>((row) => {
      const identity = identities.get(`${row.actorType}:${row.actorUuid}`);
      return {
        actorType: row.actorType,
        actorUuid: row.actorUuid,
        name: identity?.name ?? "Unknown",
        ...(row.actorType === "user"
          ? { avatarSeed: identity?.avatarSeed ?? null }
          : {}),
      };
    })
    .filter(
      (actor) =>
        !searchLower || actor.name.toLowerCase().includes(searchLower),
    )
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, actorCap);

  return {
    actors,
    actions: actionRows.map((row) => row.action),
    entities,
  };
}

export interface ActivityCreateParams {
  companyUuid: string;
  projectUuid: string;
  targetType: TargetType;
  targetUuid: string;
  actorType: string;
  actorUuid: string;
  action: string;
  value?: unknown;
  sessionUuid?: string;
  sessionName?: string;
}

// Activity response format with actor names
export interface ActivityResponse {
  uuid: string;
  targetType: string;
  targetUuid: string;
  action: string;
  actorType: string;
  actorName: string;
  actorUuid: string;
  actorAvatarSeed?: string | null;
  value: unknown;
  sessionUuid?: string | null;
  sessionName?: string | null;
  createdAt: string;
}

// List activities query
export async function listActivities(params: ActivityListParams) {
  const { skip, take } = params;
  const where = buildActivityWhere(params);

  const [activities, total] = await Promise.all([
    prisma.activity.findMany({
      where,
      skip,
      take,
      orderBy: { createdAt: "desc" },
      select: {
        uuid: true,
        targetType: true,
        targetUuid: true,
        actorType: true,
        actorUuid: true,
        action: true,
        value: true,
        sessionUuid: true,
        sessionName: true,
        createdAt: true,
      },
    }),
    prisma.activity.count({ where }),
  ]);

  return { activities, total };
}

// List activities query (with actor name resolution)
export async function listActivitiesWithActorNames(
  params: ActivityListParams
): Promise<{ activities: ActivityResponse[]; total: number }> {
  const { activities: rawActivities, total } = await listActivities(params);
  const identities = await batchResolveActorIdentities(params.companyUuid, rawActivities.map(activity => ({ type: activity.actorType, uuid: activity.actorUuid })));

  // Batch resolve actor names
  const activities: ActivityResponse[] = await Promise.all(
    rawActivities.map(async (activity) => {
      const actor = identities.get(`${activity.actorType}:${activity.actorUuid}`);
      return {
        uuid: activity.uuid,
        targetType: activity.targetType,
        targetUuid: activity.targetUuid,
        action: activity.action,
        actorType: activity.actorType,
        actorName: actor?.name || "Unknown",
        actorUuid: activity.actorUuid,
        ...(activity.actorType === "user" ? { actorAvatarSeed: actor?.avatarSeed ?? null } : {}),
        value: activity.value,
        sessionUuid: activity.sessionUuid,
        sessionName: activity.sessionName,
        createdAt: activity.createdAt.toISOString(),
      };
    })
  );

  return { activities, total };
}

type ActivityDb = Omit<typeof prisma, "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends">;

function buildActivityWrite({
  companyUuid,
  projectUuid,
  targetType,
  targetUuid,
  actorType,
  actorUuid,
  action,
  value,
  sessionUuid,
  sessionName,
}: ActivityCreateParams) {
  return {
    data: {
      companyUuid,
      projectUuid,
      targetType,
      targetUuid,
      actorType,
      actorUuid,
      action,
      value: value || undefined,
      sessionUuid: sessionUuid || undefined,
      sessionName: sessionName || undefined,
    },
  };
}

function publishActivity(params: ActivityCreateParams, uuid: string) {
  eventBus.emit("activity", {
    companyUuid: params.companyUuid,
    projectUuid: params.projectUuid,
    targetType: params.targetType,
    targetUuid: params.targetUuid,
    actorType: params.actorType,
    actorUuid: params.actorUuid,
    action: params.action,
    value: params.value,
    sessionUuid: params.sessionUuid,
    sessionName: params.sessionName,
    uuid,
  });
}

// Create Activity
export async function createActivity(params: ActivityCreateParams) {
  const write = buildActivityWrite(params);
  // Publish after commit: downstream notification listeners use global Prisma.
  const activity = params.action === "start_development"
    ? await prisma.$transaction(async (tx) => {
        await lockResearchProject(tx, params.companyUuid, params.projectUuid);
        return tx.activity.create(write);
      })
    : await prisma.activity.create(write);

  publishActivity(params, activity.uuid);

  return activity;
}

// Create an Activity inside the caller's transaction, so the audited change and
// its audit row commit (or roll back) together. Call publish() AFTER the
// transaction commits — listeners read through the global client.
export async function createActivityInTx(tx: ActivityDb, params: ActivityCreateParams) {
  const activity = await tx.activity.create(buildActivityWrite(params));
  return { activity, publish: () => publishActivity(params, activity.uuid) };
}
