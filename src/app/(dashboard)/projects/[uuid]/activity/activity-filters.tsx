"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { RotateCcw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useRouter } from "@/hooks/use-progress-router";
import {
  ACTIVITY_RESET_PARAM_KEYS,
  type ActivityPageFilters,
} from "@/lib/activity-page-params";
import { ACTIVITY_TARGET_TYPES, type ActivityTargetType } from "@/lib/activity-filters";
import { buildActivityActionOptionLabels } from "@/lib/activity-action-option-labels";
import type {
  ActivityActorOption,
  ActivityEntityOption,
  ActivityFilterOptions,
} from "@/services/activity.service";
import { getActivityFilterOptionsAction } from "./actions";

export interface ActivityFilterLabels {
  title: string;
  actor: string;
  allActors: string;
  entityType: string;
  allEntityTypes: string;
  entity: string;
  allEntities: string;
  entityDisabled: string;
  searchEntities: string;
  action: string;
  allActions: string;
  fromDate: string;
  toDate: string;
  reset: string;
  noOptions: string;
  entitySearchError: string;
  invalidDateRange: string;
}

interface ActivityFiltersProps {
  projectUuid: string;
  basePath: string;
  searchParamsString: string;
  filters: ActivityPageFilters;
  dateInvalidRange?: boolean;
  initialOptions: ActivityFilterOptions;
  labels: ActivityFilterLabels;
  entityTypeLabels: Record<string, string>;
  actionLabels: Record<string, string>;
}

const ALL_VALUE = "all";
const ENTITY_SEARCH_DEBOUNCE_MS = 250;
const DATE_ONLY_VALUE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function actorOptionValue(actor: Pick<ActivityActorOption, "actorType" | "actorUuid">): string {
  return `${actor.actorType}:${actor.actorUuid}`;
}

/**
 * Client-side quick check for a reversed date-only range (`from > to`).
 * Kiểm tra nhanh phía client khoảng ngày bị đảo (`from > to`).
 *
 * @param from Normalized `from` filter value. / Giá trị filter `from` đã chuẩn hoá.
 * @param to Normalized `to` filter value. / Giá trị filter `to` đã chuẩn hoá.
 * @returns True when both are YYYY-MM-DD and `from` is after `to`.
 *          True khi cả hai đều là YYYY-MM-DD và `from` sau `to`.
 */
function isReversedDateOnlyRange(
  from?: string,
  to?: string,
): boolean {
  if (!from || !to) return false;
  if (!DATE_ONLY_VALUE_PATTERN.test(from) || !DATE_ONLY_VALUE_PATTERN.test(to)) {
    return false;
  }
  return from > to;
}

export function ActivityFilters({
  projectUuid,
  basePath,
  searchParamsString,
  filters,
  dateInvalidRange = false,
  initialOptions,
  labels,
  entityTypeLabels,
  actionLabels,
}: ActivityFiltersProps) {
  const router = useRouter();
  const id = useId();

  const [actors, setActors] = useState<ActivityActorOption[]>(initialOptions.actors);
  const [actions, setActions] = useState<string[]>(initialOptions.actions);
  const [entities, setEntities] = useState<ActivityEntityOption[]>(initialOptions.entities);
  const [entitySearch, setEntitySearch] = useState("");
  const [entitySearchFailed, setEntitySearchFailed] = useState(false);

  const entitySearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const entityRequestSeq = useRef(0);

  // Keep each option slice in sync with the server response without mixing slices:
  // actor/action lists are never derived from an entity-search response.
  useEffect(() => {
    setActors(initialOptions.actors);
  }, [initialOptions.actors]);

  useEffect(() => {
    setActions(initialOptions.actions);
  }, [initialOptions.actions]);

  useEffect(() => {
    setEntities(initialOptions.entities);
    setEntitySearch("");
    setEntitySearchFailed(false);
  }, [initialOptions.entities]);

  useEffect(() => {
    return () => {
      if (entitySearchTimer.current) clearTimeout(entitySearchTimer.current);
    };
  }, []);

  const navigate = useCallback(
    (mutate: (params: URLSearchParams) => void) => {
      const params = new URLSearchParams(searchParamsString);
      mutate(params);
      const query = params.toString();
      router.push(`${basePath}${query ? `?${query}` : ""}`, { scroll: false });
    },
    [basePath, router, searchParamsString],
  );

  const updateFilter = useCallback(
    (mutate: (params: URLSearchParams) => void) => {
      navigate((params) => {
        mutate(params);
        // Any filter change resets pagination to page 1.
        params.delete("page");
      });
    },
    [navigate],
  );

  const fetchEntities = useCallback(
    async (
      targetType: ActivityTargetType | undefined,
      search: string | undefined,
    ) => {
      if (!targetType) {
        setEntities([]);
        setEntitySearchFailed(false);
        return;
      }
      const requestId = ++entityRequestSeq.current;
      try {
        const result = await getActivityFilterOptionsAction(projectUuid, {
          targetType,
          search: search?.trim() || undefined,
          entityLimit: 100,
        });
        if (requestId !== entityRequestSeq.current) return;
        if (result.success) {
          // getActivityFilterOptions applies the shared search to actors/actions too;
          // only consume the entities slice so loaded actor/action options stay intact.
          setEntities(result.data.entities);
          setEntitySearchFailed(false);
        } else {
          // Keep the previous entity options but surface a localized inline error.
          setEntitySearchFailed(true);
        }
      } catch {
        if (requestId !== entityRequestSeq.current) return;
        // Keep the previous entity options and surface a localized inline error.
        setEntitySearchFailed(true);
      }
    },
    [projectUuid],
  );

  const actorValue =
    filters.actorType && filters.actorUuid
      ? `${filters.actorType}:${filters.actorUuid}`
      : ALL_VALUE;

  const actorOptions = [...actors];
  if (
    filters.actorType &&
    filters.actorUuid &&
    !actorOptions.some(
      (actor) =>
        actor.actorType === filters.actorType &&
        actor.actorUuid === filters.actorUuid,
    )
  ) {
    actorOptions.unshift({
      actorType: filters.actorType,
      actorUuid: filters.actorUuid,
      name: `${filters.actorType}:${filters.actorUuid}`,
    });
  }

  const actionOptions = [...actions];
  if (filters.action && !actionOptions.includes(filters.action)) {
    actionOptions.unshift(filters.action);
  }

  // Shared verb labels (`created`, `task_created`, ...) are ambiguous in a
  // dropdown, so scope colliding options by entity type.
  // Label dùng chung bị trùng trong dropdown nên được thêm scope entity.
  const actionOptionLabels = buildActivityActionOptionLabels(actionOptions, {
    actionLabels,
    entityLabels: entityTypeLabels,
  });

  const entityOptions = [...entities];
  if (
    filters.targetUuid &&
    !entityOptions.some((entity) => entity.uuid === filters.targetUuid)
  ) {
    // Entity options are searched by title/name only; when a shared URL carries
    // a targetUuid not present in the current option list, keep it selectable
    // instead of assuming a uuid lookup exists.
    entityOptions.unshift({ uuid: filters.targetUuid, title: filters.targetUuid });
  }

  const handleActorChange = (value: string) => {
    updateFilter((params) => {
      if (value === ALL_VALUE) {
        params.delete("actorType");
        params.delete("actorUuid");
        return;
      }
      const separator = value.indexOf(":");
      const actorType = separator >= 0 ? value.slice(0, separator) : value;
      const actorUuid = separator >= 0 ? value.slice(separator + 1) : "";
      if (actorType) params.set("actorType", actorType);
      else params.delete("actorType");
      if (actorUuid) params.set("actorUuid", actorUuid);
      else params.delete("actorUuid");
    });
  };

  const handleTargetTypeChange = (value: string) => {
    const nextTargetType =
      value === ALL_VALUE ? undefined : (value as ActivityTargetType);
    updateFilter((params) => {
      params.delete("targetUuid");
      if (nextTargetType) params.set("targetType", nextTargetType);
      else params.delete("targetType");
    });
    // The navigation recomputes `initialOptions` on the server for the new
    // target type; fetching entities here as well would duplicate that request.
    // Điều hướng đã tính lại `initialOptions` ở server, không fetch trùng.
    setEntities([]);
    setEntitySearch("");
    setEntitySearchFailed(false);
    if (entitySearchTimer.current) {
      clearTimeout(entitySearchTimer.current);
      entitySearchTimer.current = null;
    }
  };

  const handleEntityChange = (value: string) => {
    updateFilter((params) => {
      if (value === ALL_VALUE) params.delete("targetUuid");
      else params.set("targetUuid", value);
    });
  };

  const handleEntitySearchChange = (value: string) => {
    setEntitySearch(value);
    if (entitySearchTimer.current) clearTimeout(entitySearchTimer.current);
    entitySearchTimer.current = setTimeout(() => {
      entitySearchTimer.current = null;
      void fetchEntities(filters.targetType, value);
    }, ENTITY_SEARCH_DEBOUNCE_MS);
  };

  const handleActionChange = (value: string) => {
    updateFilter((params) => {
      if (value === ALL_VALUE) params.delete("action");
      else params.set("action", value);
    });
  };

  const handleDateChange = (key: "from" | "to", value: string) => {
    const normalized = value.trim();
    updateFilter((params) => {
      if (normalized) params.set(key, normalized);
      else params.delete(key);
    });
  };

  const handleReset = () => {
    if (entitySearchTimer.current) {
      clearTimeout(entitySearchTimer.current);
      entitySearchTimer.current = null;
    }
    entityRequestSeq.current += 1;
    setEntitySearch("");
    setEntitySearchFailed(false);
    setEntities([]);
    navigate((params) => {
      for (const key of ACTIVITY_RESET_PARAM_KEYS) params.delete(key);
    });
  };

  return (
    <Card className="mb-6 border-border p-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-foreground">{labels.title}</h2>
        <Button type="button" variant="outline" size="sm" onClick={handleReset}>
          <RotateCcw className="h-3.5 w-3.5" aria-hidden />
          {labels.reset}
        </Button>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-actor`}>{labels.actor}</Label>
          <Select value={actorValue} onValueChange={handleActorChange}>
            <SelectTrigger
              id={`${id}-actor`}
              className="w-full border-border"
              aria-label={labels.actor}
            >
              <SelectValue placeholder={labels.allActors} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_VALUE}>{labels.allActors}</SelectItem>
              {actorOptions.map((actor) => (
                <SelectItem
                  key={actorOptionValue(actor)}
                  value={actorOptionValue(actor)}
                >
                  {actor.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={`${id}-target-type`}>{labels.entityType}</Label>
          <Select
            value={filters.targetType ?? ALL_VALUE}
            onValueChange={handleTargetTypeChange}
          >
            <SelectTrigger
              id={`${id}-target-type`}
              className="w-full border-border"
              aria-label={labels.entityType}
            >
              <SelectValue placeholder={labels.allEntityTypes} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_VALUE}>{labels.allEntityTypes}</SelectItem>
              {ACTIVITY_TARGET_TYPES.map((type) => (
                <SelectItem key={type} value={type}>
                  {entityTypeLabels[type] ?? type}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={`${id}-entity`}>{labels.entity}</Label>
          {filters.targetType ? (
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                type="search"
                value={entitySearch}
                onChange={(event) => handleEntitySearchChange(event.target.value)}
                placeholder={labels.searchEntities}
                aria-label={labels.searchEntities}
                className="border-border pl-8"
              />
            </div>
          ) : null}
          <Select
            value={filters.targetUuid ?? ALL_VALUE}
            onValueChange={handleEntityChange}
            disabled={!filters.targetType}
          >
            <SelectTrigger
              id={`${id}-entity`}
              className="w-full border-border"
              aria-label={labels.entity}
            >
              <SelectValue
                placeholder={
                  filters.targetType
                    ? labels.allEntities
                    : labels.entityDisabled
                }
              />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_VALUE}>{labels.allEntities}</SelectItem>
              {entityOptions.length === 0 ? (
                <p className="px-3 py-2 text-xs text-muted-foreground">
                  {labels.noOptions}
                </p>
              ) : (
                entityOptions.map((entity) => (
                  <SelectItem key={entity.uuid} value={entity.uuid}>
                    {entity.title}
                  </SelectItem>
                ))
              )}
            </SelectContent>
          </Select>
          {entitySearchFailed ? (
            <p role="alert" className="text-xs text-destructive">
              {labels.entitySearchError}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={`${id}-action`}>{labels.action}</Label>
          <Select
            value={filters.action ?? ALL_VALUE}
            onValueChange={handleActionChange}
          >
            <SelectTrigger
              id={`${id}-action`}
              className="w-full border-border"
              aria-label={labels.action}
            >
              <SelectValue placeholder={labels.allActions} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_VALUE}>{labels.allActions}</SelectItem>
              {actionOptions.map((action) => (
                <SelectItem key={action} value={action}>
                  {actionOptionLabels[action] ?? action}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={`${id}-from`}>{labels.fromDate}</Label>
          <Input
            id={`${id}-from`}
            type="date"
            value={filters.from ?? ""}
            max={filters.to || undefined}
            onChange={(event) => handleDateChange("from", event.target.value)}
            aria-label={labels.fromDate}
            className="border-border"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={`${id}-to`}>{labels.toDate}</Label>
          <Input
            id={`${id}-to`}
            type="date"
            value={filters.to ?? ""}
            min={filters.from || undefined}
            onChange={(event) => handleDateChange("to", event.target.value)}
            aria-label={labels.toDate}
            className="border-border"
          />
        </div>
      </div>
      {dateInvalidRange || isReversedDateOnlyRange(filters.from, filters.to) ? (
        <p role="alert" className="mt-3 text-xs text-destructive">
          {labels.invalidDateRange}
        </p>
      ) : null}
    </Card>
  );
}
