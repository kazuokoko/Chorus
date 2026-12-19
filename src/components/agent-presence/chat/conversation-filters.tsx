"use client";

// Conversation-list filter chips + popover: project / idea / task / proposal /
// time range / actor. Every filter maps 1:1 to the `GET /api/daemon-sessions`
// query params implemented by the API task; this component only presents the
// chips and emits normalized filter values to the container.
//
// Bộ lọc danh sách hội thoại + popover: project / idea / task / proposal /
// khoảng thời gian / người thực hiện. Mỗi bộ lọc ánh xạ trực tiếp tới query param
// của `GET /api/daemon-sessions`; component chỉ hiển thị chip và phát giá trị
// filter đã chuẩn hoá lên container.

import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { RotateCcw, Search, SlidersHorizontal, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { authFetch } from "@/lib/auth-client";

export interface ConversationFilters {
  projectUuid?: string;
  ideaUuid?: string;
  taskUuid?: string;
  proposalUuid?: string;
  actorUuid?: string;
  /** Inclusive lower bound (YYYY-MM-DD or ISO). */
  from?: string;
  /** Upper bound (YYYY-MM-DD or ISO; date-only includes the whole day). */
  to?: string;
}

export const EMPTY_CONVERSATION_FILTERS: ConversationFilters = {};

/** Canonical filter parameter order for `GET /api/daemon-sessions`. */
const FILTER_KEYS = [
  "projectUuid",
  "ideaUuid",
  "taskUuid",
  "proposalUuid",
  "actorUuid",
  "from",
  "to",
] as const;

/**
 * Count active (non-empty) conversation filters.
 * Đếm số bộ lọc hội thoại đang bật (không rỗng).
 */
export function activeConversationFilterCount(filters: ConversationFilters): number {
  let count = 0;
  for (const key of FILTER_KEYS) {
    const value = filters[key];
    if (typeof value === "string" && value.trim().length > 0) count += 1;
  }
  return count;
}

/**
 * Build the `GET /api/daemon-sessions` URL for a list page including all active
 * filters. Kept pure so pagination URLs stay deterministic across the first page,
 * "load more" cursor pages, and the 15s refresh.
 *
 * Dựng URL `GET /api/daemon-sessions` cho một trang danh sách kèm mọi bộ lọc,
 * thuần tuý để URL trang đầu, "tải thêm" và poll 15s luôn nhất quán.
 */
export function buildConversationListQuery(opts: {
  agentUuid?: string;
  limit?: number;
  before?: string | null;
  filters?: ConversationFilters;
}): string {
  const params = new URLSearchParams();
  if (opts.agentUuid) params.set("agentUuid", opts.agentUuid);
  if (opts.limit !== undefined) params.set("limit", String(opts.limit));
  if (opts.before) params.set("before", opts.before);
  const filters = opts.filters ?? {};
  for (const key of FILTER_KEYS) {
    const value = filters[key]?.trim();
    if (value) params.set(key, value);
  }
  const query = params.toString();
  return query ? `/api/daemon-sessions?${query}` : "/api/daemon-sessions";
}

/** Remove blank keys while keeping only the supported filter fields. */
function cleanFilters(next: ConversationFilters): ConversationFilters {
  const clean: ConversationFilters = {};
  for (const key of FILTER_KEYS) {
    const value = next[key]?.trim();
    if (value) clean[key] = value;
  }
  return clean;
}

interface Option {
  uuid: string;
  label: string;
}

const ENTITY_SEARCH_DEBOUNCE_MS = 250;

/** Searchable entity picker for idea / task / proposal filters. */
function EntityFilterPicker({
  type,
  label,
  placeholder,
  selectedUuid,
  selectedLabel,
  projectUuid,
  onSelect,
  onClear,
}: {
  type: "idea" | "task" | "proposal";
  label: string;
  placeholder: string;
  selectedUuid?: string;
  selectedLabel?: string;
  projectUuid?: string;
  onSelect: (uuid: string, label: string) => void;
  onClear: () => void;
}) {
  const t = useTranslations("daemonChat");
  const id = useId();
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<Option[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setOptions([]);
      setLoading(false);
      setFailed(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          types: type,
          q: trimmed,
          limit: "10",
        });
        if (projectUuid) {
          params.set("scope", "project");
          params.set("scopeUuid", projectUuid);
        }
        const res = await authFetch(`/api/search?${params.toString()}`);
        if (cancelled) return;
        if (!res.ok) {
          setFailed(true);
          setOptions([]);
          return;
        }
        const json = await res.json();
        if (cancelled) return;
        if (json.success && Array.isArray(json.data?.results)) {
          setOptions(
            (json.data.results as Array<{ entityType: string; uuid: string; title: string }>)
              .filter((row) => row.entityType === type)
              .map((row) => ({ uuid: row.uuid, label: row.title })),
          );
          setFailed(false);
        } else {
          setFailed(true);
          setOptions([]);
        }
      } catch {
        if (cancelled) return;
        setFailed(true);
        setOptions([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, ENTITY_SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, type, projectUuid]);

  return (
    <div className="space-y-1.5">
      <Label htmlFor={`${id}-input`} className="text-[12px]">
        {label}
      </Label>
      {selectedUuid ? (
        <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-2 py-1.5">
          <span className="truncate text-[12px] text-foreground">
            {selectedLabel || selectedUuid}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onClear}
            aria-label={t("filters.clearField", { field: label })}
          >
            <X className="h-3 w-3" aria-hidden />
          </Button>
        </div>
      ) : (
        <>
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              id={`${id}-input`}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={placeholder}
              aria-label={placeholder}
              className="h-8 border-border pl-8 text-[12px]"
            />
          </div>
          {loading ? (
            <p className="text-[11px] text-muted-foreground">
              {t("filters.searching")}
            </p>
          ) : failed ? (
            <p role="alert" className="text-[11px] text-destructive">
              {t("filters.searchError")}
            </p>
          ) : query.trim().length > 0 && options.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              {t("filters.noOptions")}
            </p>
          ) : null}
          {options.length > 0 && (
            <div className="flex max-h-28 flex-col overflow-y-auto rounded-md border border-border">
              {options.map((option) => (
                <Button
                  key={option.uuid}
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    onSelect(option.uuid, option.label);
                    setQuery("");
                  }}
                  className="h-auto w-full justify-start rounded-none px-2 py-1.5 text-left text-[12px] font-normal"
                >
                  <span className="truncate">{option.label}</span>
                </Button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** Searchable actor picker backed by `/api/mentionables`. */
function ActorFilterPicker({
  selectedUuid,
  selectedLabel,
  onSelect,
  onClear,
}: {
  selectedUuid?: string;
  selectedLabel?: string;
  onSelect: (uuid: string, label: string) => void;
  onClear: () => void;
}) {
  const t = useTranslations("daemonChat");
  const id = useId();
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<Array<Option & { actorType: string }>>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (selectedUuid) {
      setOptions([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          q: query.trim(),
          limit: "10",
        });
        const res = await authFetch(`/api/mentionables?${params.toString()}`);
        if (cancelled) return;
        if (!res.ok) {
          setFailed(true);
          setOptions([]);
          return;
        }
        const json = await res.json();
        if (cancelled) return;
        if (json.success && Array.isArray(json.data)) {
          setOptions(
            (json.data as Array<{ type: string; uuid: string; name: string }>)
              .filter((row) => row.uuid && row.name)
              .map((row) => ({
                uuid: row.uuid,
                label: row.name,
                actorType: row.type,
              })),
          );
          setFailed(false);
        } else {
          setFailed(true);
          setOptions([]);
        }
      } catch {
        if (cancelled) return;
        setFailed(true);
        setOptions([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, ENTITY_SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, selectedUuid]);

  return (
    <div className="space-y-1.5">
      <Label htmlFor={`${id}-input`} className="text-[12px]">
        {t("filters.actor")}
      </Label>
      {selectedUuid ? (
        <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-2 py-1.5">
          <span className="truncate text-[12px] text-foreground">
            {selectedLabel || selectedUuid}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onClear}
            aria-label={t("filters.clearField", { field: t("filters.actor") })}
          >
            <X className="h-3 w-3" aria-hidden />
          </Button>
        </div>
      ) : (
        <>
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              id={`${id}-input`}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("filters.searchActor")}
              aria-label={t("filters.searchActor")}
              className="h-8 border-border pl-8 text-[12px]"
            />
          </div>
          {loading ? (
            <p className="text-[11px] text-muted-foreground">
              {t("filters.searching")}
            </p>
          ) : failed ? (
            <p role="alert" className="text-[11px] text-destructive">
              {t("filters.searchError")}
            </p>
          ) : query.trim().length > 0 && options.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              {t("filters.noOptions")}
            </p>
          ) : null}
          {options.length > 0 && (
            <div className="flex max-h-28 flex-col overflow-y-auto rounded-md border border-border">
              {options.map((option) => {
                const displayLabel = `${option.label} (${
                  option.actorType === "agent"
                    ? t("filters.actorAgent")
                    : t("filters.actorUser")
                })`;
                return (
                  <Button
                    key={`${option.actorType}:${option.uuid}`}
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      onSelect(option.uuid, displayLabel);
                      setQuery("");
                    }}
                    className="h-auto w-full justify-start rounded-none px-2 py-1.5 text-left text-[12px] font-normal"
                  >
                    <span className="truncate">{displayLabel}</span>
                  </Button>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function ConversationFiltersBar({
  filters,
  onChange,
}: {
  filters: ConversationFilters;
  onChange: (next: ConversationFilters) => void;
}) {
  const t = useTranslations("daemonChat");
  const projectSelectId = useId();
  const fromId = useId();
  const toId = useId();
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState<Option[]>([]);
  const [labels, setLabels] = useState<Record<string, string>>({});
  // Guard refs keep the "already fetched / in flight" state out of the effect
  // dependencies so starting a request never triggers the cleanup that would
  // cancel it. Loaded is set only after a successful response so a failed
  // fetch retries the next time the popover is opened.
  // Dùng ref tách guard khỏi dependency của effect để việc bắt đầu request
  // không kích hoạt cleanup huỷ chính request đó; chỉ đánh dấu đã tải khi
  // thành công để lần mở sau có thể thử lại nếu lỗi.
  const projectsLoadedRef = useRef(false);
  const projectsLoadingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open || projectsLoadedRef.current || projectsLoadingRef.current) return;
    projectsLoadingRef.current = true;
    (async () => {
      try {
        const res = await authFetch("/api/projects?pageSize=100");
        if (!res.ok) return;
        const json = await res.json();
        if (!mountedRef.current) return;
        if (json.success && Array.isArray(json.data)) {
          setProjects(
            (json.data as Array<{ uuid: string; name: string }>).map((p) => ({
              uuid: p.uuid,
              label: p.name,
            })),
          );
          projectsLoadedRef.current = true;
        }
      } catch {
        // Options stay empty; selecting by existing value still works.
        // Retries on the next open because loaded is not marked.
      } finally {
        projectsLoadingRef.current = false;
      }
    })();
  }, [open]);

  const rememberLabel = (key: string, label: string) => {
    setLabels((prev) => ({ ...prev, [key]: label }));
  };

  const apply = (next: ConversationFilters) => {
    onChange(cleanFilters(next));
  };

  const reset = () => {
    setLabels({});
    onChange({});
  };

  const count = activeConversationFilterCount(filters);
  const invalidRange =
    !!filters.from && !!filters.to && filters.from > filters.to;

  const projectLabel =
    filters.projectUuid
      ? labels[`project:${filters.projectUuid}`] ??
        projects.find((p) => p.uuid === filters.projectUuid)?.label ??
        filters.projectUuid.slice(0, 8)
      : "";
  const ideaLabel = filters.ideaUuid
    ? labels[`idea:${filters.ideaUuid}`] ?? filters.ideaUuid.slice(0, 8)
    : "";
  const taskLabel = filters.taskUuid
    ? labels[`task:${filters.taskUuid}`] ?? filters.taskUuid.slice(0, 8)
    : "";
  const proposalLabel = filters.proposalUuid
    ? labels[`proposal:${filters.proposalUuid}`] ??
      filters.proposalUuid.slice(0, 8)
    : "";
  const actorLabel = filters.actorUuid
    ? labels[`actor:${filters.actorUuid}`] ?? filters.actorUuid.slice(0, 8)
    : "";

  const chips: Array<{ key: string; text: string; onRemove: () => void }> = [];
  if (filters.projectUuid) {
    chips.push({
      key: "project",
      text: `${t("filters.project")}: ${projectLabel}`,
      onRemove: () => apply({ ...filters, projectUuid: undefined }),
    });
  }
  if (filters.ideaUuid) {
    chips.push({
      key: "idea",
      text: `${t("filters.idea")}: ${ideaLabel}`,
      onRemove: () => apply({ ...filters, ideaUuid: undefined }),
    });
  }
  if (filters.taskUuid) {
    chips.push({
      key: "task",
      text: `${t("filters.task")}: ${taskLabel}`,
      onRemove: () => apply({ ...filters, taskUuid: undefined }),
    });
  }
  if (filters.proposalUuid) {
    chips.push({
      key: "proposal",
      text: `${t("filters.proposal")}: ${proposalLabel}`,
      onRemove: () => apply({ ...filters, proposalUuid: undefined }),
    });
  }
  if (filters.actorUuid) {
    chips.push({
      key: "actor",
      text: `${t("filters.actor")}: ${actorLabel}`,
      onRemove: () => apply({ ...filters, actorUuid: undefined }),
    });
  }
  if (filters.from || filters.to) {
    chips.push({
      key: "time",
      text: t("filters.timeRangeChip", {
        from: filters.from || "…",
        to: filters.to || "…",
      }),
      onRemove: () => apply({ ...filters, from: undefined, to: undefined }),
    });
  }

  return (
    <div className="flex flex-col gap-2 px-1" data-testid="conversation-filters">
      <div className="flex items-center justify-between gap-2">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={t("filters.button")}
              className={`h-8 gap-1.5 rounded-full px-3 text-[12px] font-medium ${
                count > 0 ? "border-primary text-primary" : ""
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
              {t("filters.button")}
              {count > 0 && (
                <Badge
                  variant="secondary"
                  className="h-4 px-1 text-[10px] leading-none"
                >
                  {count}
                </Badge>
              )}
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="max-h-[70vh] w-[340px] overflow-y-auto p-3"
          >
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-foreground">
                  {t("filters.title")}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={reset}
                  className="gap-1"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden />
                  {t("filters.reset")}
                </Button>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={projectSelectId} className="text-[12px]">
                  {t("filters.project")}
                </Label>
                <Select
                  value={filters.projectUuid ?? "all"}
                  onValueChange={(value) => {
                    if (value === "all") {
                      apply({ ...filters, projectUuid: undefined });
                    } else {
                      const label =
                        projects.find((p) => p.uuid === value)?.label ?? value;
                      rememberLabel(`project:${value}`, label);
                      apply({ ...filters, projectUuid: value });
                    }
                  }}
                >
                  <SelectTrigger
                    id={projectSelectId}
                    aria-label={t("filters.project")}
                    className="h-8 w-full border-border text-[12px]"
                  >
                    <SelectValue placeholder={t("filters.allProjects")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t("filters.allProjects")}</SelectItem>
                    {filters.projectUuid &&
                      !projects.some((p) => p.uuid === filters.projectUuid) && (
                        <SelectItem value={filters.projectUuid}>
                          {filters.projectUuid}
                        </SelectItem>
                      )}
                    {projects.map((project) => (
                      <SelectItem key={project.uuid} value={project.uuid}>
                        {project.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <EntityFilterPicker
                type="idea"
                label={t("filters.idea")}
                placeholder={t("filters.searchIdea")}
                selectedUuid={filters.ideaUuid}
                selectedLabel={ideaLabel}
                projectUuid={filters.projectUuid}
                onSelect={(uuid, label) => {
                  rememberLabel(`idea:${uuid}`, label);
                  apply({ ...filters, ideaUuid: uuid });
                }}
                onClear={() => apply({ ...filters, ideaUuid: undefined })}
              />

              <EntityFilterPicker
                type="task"
                label={t("filters.task")}
                placeholder={t("filters.searchTask")}
                selectedUuid={filters.taskUuid}
                selectedLabel={taskLabel}
                projectUuid={filters.projectUuid}
                onSelect={(uuid, label) => {
                  rememberLabel(`task:${uuid}`, label);
                  apply({ ...filters, taskUuid: uuid });
                }}
                onClear={() => apply({ ...filters, taskUuid: undefined })}
              />

              <EntityFilterPicker
                type="proposal"
                label={t("filters.proposal")}
                placeholder={t("filters.searchProposal")}
                selectedUuid={filters.proposalUuid}
                selectedLabel={proposalLabel}
                projectUuid={filters.projectUuid}
                onSelect={(uuid, label) => {
                  rememberLabel(`proposal:${uuid}`, label);
                  apply({ ...filters, proposalUuid: uuid });
                }}
                onClear={() => apply({ ...filters, proposalUuid: undefined })}
              />

              <ActorFilterPicker
                selectedUuid={filters.actorUuid}
                selectedLabel={actorLabel}
                onSelect={(uuid, label) => {
                  rememberLabel(`actor:${uuid}`, label);
                  apply({ ...filters, actorUuid: uuid });
                }}
                onClear={() => apply({ ...filters, actorUuid: undefined })}
              />

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1.5">
                  <Label htmlFor={fromId} className="text-[12px]">
                    {t("filters.fromDate")}
                  </Label>
                  <Input
                    id={fromId}
                    type="date"
                    value={filters.from ?? ""}
                    max={filters.to || undefined}
                    onChange={(event) =>
                      apply({ ...filters, from: event.target.value || undefined })
                    }
                    aria-label={t("filters.fromDate")}
                    className="h-8 border-border text-[12px]"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={toId} className="text-[12px]">
                    {t("filters.toDate")}
                  </Label>
                  <Input
                    id={toId}
                    type="date"
                    value={filters.to ?? ""}
                    min={filters.from || undefined}
                    onChange={(event) =>
                      apply({ ...filters, to: event.target.value || undefined })
                    }
                    aria-label={t("filters.toDate")}
                    className="h-8 border-border text-[12px]"
                  />
                </div>
              </div>
              {invalidRange && (
                <p role="alert" className="text-[11px] text-destructive">
                  {t("filters.invalidDateRange")}
                </p>
              )}
            </div>
          </PopoverContent>
        </Popover>
        {count > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={reset}
            className="text-[11px] text-muted-foreground"
          >
            {t("filters.reset")}
          </Button>
        )}
      </div>

      {chips.length > 0 && (
        <div className="flex flex-wrap gap-1.5" data-testid="active-filter-chips">
          {chips.map((chip) => (
            <Badge
              key={chip.key}
              variant="outline"
              data-testid={`filter-chip-${chip.key}`}
              className="gap-1 border-primary/40 bg-primary/5 py-0.5 pl-2 pr-1 text-[11px] font-medium text-foreground"
            >
              <span className="max-w-[160px] truncate">{chip.text}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={chip.onRemove}
                aria-label={t("filters.removeFilter", { filter: chip.text })}
                className="h-4 w-4 rounded-full p-0 text-muted-foreground hover:text-foreground"
              >
                <X className="h-2.5 w-2.5" aria-hidden />
              </Button>
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}
