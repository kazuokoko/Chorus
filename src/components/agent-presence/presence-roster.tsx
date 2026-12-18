"use client";

// Shared presence roster — the FULL clipboard-agent list (online + offline)
// behind the bottom-right daemon-presence entry, with a four-lens segmented
// switch (All / Workgroups / Agent type / Status), a name/host/cwd search, and
// collapsible sections.
//
// Evolution: this body originally listed only ONLINE agents (a "who is live right
// now" drill-down). The grouped-roster change keeps that trigger contract — the
// floating button still shows only the online agent count and its idle/loading/
// error states — but the POPOVER now renders the full roster so offline agents
// remain discoverable, grouped by workgroup / client type / status as selected.
//
// Per-agent default-collapsed expand state, deterministic ordering,
// running/queued execution rows (with the Interrupt control), interrupted-row
// exclusion, and the 0-online daemon-connect CTA all carry over unchanged.
// Everything here is presentational + prop-driven; the only fetch is the
// one-shot workgroup aggregate owned by `useAgentWorkgroups` (scoped to the open
// popover), and the connection/execution dataset remains the shell-level
// AgentPresenceProvider's job.
//
// Imports come from the sibling module files (not the barrel index) so this file
// can itself be re-exported from the index without a circular import.

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, ListChecks, Play, RotateCw, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { StatusDot } from "./status";
import {
  AgentGroupHeader,
  InstanceRow,
  groupConnectionsByAgent,
  useInstanceActivity,
  type AgentInstanceGroup,
} from "./instance-group";
import { useClientTypeLabel } from "./hooks";
import { ExecutionRow, ExecutionSection } from "./execution-row";
import { DaemonConnectCta } from "./daemon-connect-cta";
import {
  buildRosterSections,
  filterRosterGroups,
  type RosterGroupMode,
  type RosterSection,
  type RosterWorkgroupsState,
} from "./roster-sections";
import {
  readStoredRosterMode,
  writeStoredRosterMode,
} from "./roster-mode-storage";
import { useAgentWorkgroups } from "./use-workgroups";
import type { ConnectionView, ExecutionView } from "./types";

// The status dot rendered in the entry trigger. Four states:
//  - online (count > 0) → the shared pulsing-green StatusDot (halo gated behind
//    motion-safe so reduced-motion degrades to a static dot),
//  - idle (0 online) / loading → the shared flat grey StatusDot (offline form),
//  - error   → an amber/"unavailable" dot, never green and never a count.
// The online + idle branches REUSE the shared StatusDot so the pulse/grey
// vocabulary can never drift from the modal/page; only the amber error dot is
// entry-local (StatusDot has no error state).
export function PillDot({
  state,
}: {
  state: "loading" | "error" | "idle" | "online";
}) {
  if (state === "error") {
    return (
      <span
        aria-hidden
        className="inline-flex h-2.5 w-2.5 shrink-0 rounded-full bg-[#D97706] opacity-90"
      />
    );
  }
  // online → pulsing green; idle + loading → flat grey.
  return (
    <span className="shrink-0">
      <StatusDot online={state === "online"} size="md" />
    </span>
  );
}

// Derive the single rendered presence state from (status, onlineCount). Loading
// and error are owned by the provider's poll lifecycle; idle vs online is purely
// the count once the poll has settled to "ok". Pure — unit-testable.
export function deriveDotState(
  status: "loading" | "ok" | "error",
  onlineCount: number,
): "loading" | "error" | "idle" | "online" {
  return status === "loading"
    ? "loading"
    : status === "error"
      ? "error"
      : onlineCount > 0
        ? "online"
        : "idle";
}

// One instance sub-row inside an agent group. The path-first `InstanceRow`
// (cwd + host-conditional suffix + tinted activity dot) is the drill-down
// identity; nested beneath it the instance's running/queued executions render
// as the SAME stacked `ExecutionRow`s. Interrupted rows are dropped here (the
// roster has no resume affordance — that is the modal's job). An ONLINE instance
// with no running/queued work shows the quiet idle line instead, never a blank gap.
function RosterInstanceRow({
  connection,
  executions,
  showHost,
  nowMs,
}: {
  connection: ConnectionView;
  executions: ExecutionView[];
  showHost: boolean;
  nowMs: number;
}) {
  const t = useTranslations("agentPresence");
  const ta = useTranslations("agentConnections");
  const { text, dot } = useInstanceActivity(connection, executions, nowMs);

  const running = executions.filter((e) => e.status === "running");
  const queued = executions.filter((e) => e.status === "queued");
  const hasActive = running.length > 0 || queued.length > 0;
  const online = connection.effectiveStatus === "online";

  return (
    <div className="flex flex-col gap-2.5">
      <InstanceRow
        connection={connection}
        showHost={showHost}
        activity={text}
        dot={dot}
      />
      {hasActive ? (
        <div className="flex flex-col gap-4 pl-1">
          {running.length > 0 && (
            <ExecutionSection
              icon={Play}
              label={ta("execRunning")}
              count={running.length}
            >
              {running.map((exec) => (
                <ExecutionRow
                  key={exec.uuid}
                  exec={exec}
                  nowMs={nowMs}
                  layout="stacked"
                />
              ))}
            </ExecutionSection>
          )}
          {queued.length > 0 && (
            <ExecutionSection
              icon={ListChecks}
              label={ta("execQueued")}
              count={queued.length}
            >
              {queued.map((exec) => (
                <ExecutionRow
                  key={exec.uuid}
                  exec={exec}
                  nowMs={nowMs}
                  layout="stacked"
                />
              ))}
            </ExecutionSection>
          )}
        </div>
      ) : (
        online && (
          <p className="pl-1 text-[12px] text-muted-foreground">{t("connectionIdle")}</p>
        )
      )}
    </div>
  );
}

// One agent group: a host-conditional COLLAPSIBLE header + (when expanded) one
// path-first sub-row per ONLINE instance. DEFAULT COLLAPSED — the roster is
// glanceable, so the per-cwd rows are opt-in noise revealed via the header toggle.
function RosterAgentGroup({
  group,
  executionsByConnection,
  nowMs,
  expanded,
  onToggle,
}: {
  group: AgentInstanceGroup;
  executionsByConnection: Record<string, ExecutionView[]>;
  nowMs: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <AgentGroupHeader group={group} expanded={expanded} onToggle={onToggle} />
      {expanded && (
        <div className="flex flex-col gap-3 pl-7">
          {group.connections.map((connection) => (
            <RosterInstanceRow
              key={connection.uuid}
              connection={connection}
              executions={executionsByConnection[connection.uuid] ?? []}
              showHost={group.multiHost}
              nowMs={nowMs}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ===== Segmented switch =====

// One-of-four lens switch. Rendered as real toggle buttons (not a native
// <select>) so every option stays one tap away and the current lens is visible
// without opening a menu. `aria-pressed` communicates the exclusive state; the
// active pill uses the warm Chorus card skin.
function RosterModeSwitch({
  mode,
  onChange,
}: {
  mode: RosterGroupMode;
  onChange: (mode: RosterGroupMode) => void;
}) {
  const t = useTranslations("agentPresence.roster");
  const options: { mode: RosterGroupMode; label: string }[] = [
    { mode: "all", label: t("modeAll") },
    { mode: "workgroup", label: t("modeWorkgroup") },
    { mode: "clientType", label: t("modeClientType") },
    { mode: "status", label: t("modeStatus") },
  ];
  return (
    <div
      role="group"
      aria-label={t("modeSwitchAria")}
      className="flex items-center gap-0.5 rounded-lg bg-[#F0EDE8] p-0.5 dark:bg-[#1f1e1c]"
    >
      {options.map((option) => {
        const active = option.mode === mode;
        return (
          <button
            key={option.mode}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.mode)}
            className={`min-w-0 flex-1 truncate rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors ${
              active
                ? "bg-card text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

// One collapsible section header: label + agent count + rotating chevron. The
// whole row is the toggle (keyboard accessible), mirroring the per-agent header.
function RosterSectionHeader({
  label,
  count,
  expanded,
  onToggle,
}: {
  label: string;
  count: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const t = useTranslations("agentPresence.roster");
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={expanded}
      aria-label={
        expanded
          ? t("collapseSection", { section: label })
          : t("expandSection", { section: label })
      }
      className="flex w-full items-center justify-between gap-2 rounded-md px-1 py-1 text-left hover:bg-[#FBF4EF] dark:hover:bg-[#26241f]"
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[#B7AE9F] transition-transform ${
            expanded ? "rotate-180" : ""
          }`}
          aria-hidden
        />
        <span className="truncate text-[12px] font-semibold text-foreground">
          {label}
        </span>
      </span>
      <span className="shrink-0 rounded-full bg-[#F0EDE8] px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground dark:bg-[#1f1e1c]">
        {count}
      </span>
    </button>
  );
}

// Resolve a section's human label. Workgroup sections use the project name
// verbatim; client-type sections reuse the shared localized client label;
// status/ungrouped use roster i18n keys.
function useSectionLabel(): (section: RosterSection) => string {
  const t = useTranslations("agentPresence.roster");
  const clientTypeLabel = useClientTypeLabel();
  return (section) => {
    switch (section.kind) {
      case "workgroup":
        return section.projectName ?? "";
      case "status":
        return section.status === "online"
          ? t("sectionOnline")
          : t("sectionOffline");
      case "ungrouped":
        return t("sectionUngrouped");
      case "clientType":
        return clientTypeLabel(section.clientType ?? "");
      default:
        return t("modeAll");
    }
  };
}

// The roster body: the full agent roster (online + offline) behind a four-lens
// segmented switch, with a name/host/cwd search and collapsible sections.
//
// - The TRIGGER keeps its own online-only count/state (owned by the entry); this
//   body deliberately stops applying `onlineConnectionsOnly` so every lens can
//   show offline agents too.
// - Workgroups are fetched once per open session by `useAgentWorkgroups` and
//   only affect the workgroup lens (local loading/error, never the trigger).
// - The chosen lens is remembered in localStorage; an unreadable/corrupt value
//   falls back to "all".
// - Per-agent expand state and per-section collapse state live here so toggling
//   one row never re-fetches or re-mounts the others.
export function PresenceRosterBody({
  connections,
  executionsByConnection,
  nowMs,
}: {
  connections: ConnectionView[];
  executionsByConnection: Record<string, ExecutionView[]>;
  nowMs: number;
}) {
  const t = useTranslations("agentPresence.roster");
  const [mode, setMode] = useState<RosterGroupMode>("all");
  const [query, setQuery] = useState("");
  const [expandedAgents, setExpandedAgents] = useState<Set<string>>(new Set());
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(
    new Set(),
  );
  const {
    status: workgroupsStatus,
    workgroups: workgroupsByAgent,
    retry: retryWorkgroups,
  } = useAgentWorkgroups();

  // Restore the remembered lens after mount (localStorage is not available
  // during SSR; reading it in an effect also keeps the first paint stable).
  useEffect(() => {
    setMode(readStoredRosterMode(window.localStorage));
  }, []);

  const changeMode = (next: RosterGroupMode) => {
    setMode(next);
    writeStoredRosterMode(window.localStorage, next);
  };

  const toggleAgent = (scope: string, agentUuid: string) =>
    setExpandedAgents((prev) => {
      const key = `${scope}:${agentUuid}`;
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const toggleSection = (key: string) =>
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  // The FULL roster (online + offline), agent-grouped in the shared stable
  // presence order, then narrowed by the name/host/cwd search. Sections are
  // built from the filtered groups so empty sections disappear for free.
  const allGroups = useMemo(
    () => groupConnectionsByAgent(connections, executionsByConnection),
    [connections, executionsByConnection],
  );
  const filteredGroups = useMemo(
    () => filterRosterGroups(allGroups, query),
    [allGroups, query],
  );
  const workgroupsState = useMemo<RosterWorkgroupsState>(
    () =>
      workgroupsStatus === "ok"
        ? { state: "ready", byAgent: workgroupsByAgent }
        : { state: workgroupsStatus },
    [workgroupsStatus, workgroupsByAgent],
  );
  const roster = useMemo(
    () =>
      buildRosterSections({
        groups: filteredGroups,
        mode,
        workgroups: workgroupsState,
      }),
    [filteredGroups, mode, workgroupsState],
  );

  const sectionLabel = useSectionLabel();
  const onlineCount = connections.filter(
    (connection) => connection.effectiveStatus === "online",
  ).length;

  if (connections.length === 0) {
    return <DaemonConnectCta variant="compact" />;
  }

  const renderGroups = (groups: AgentInstanceGroup[], scope: string) =>
    groups.map((group) => (
      <RosterAgentGroup
        key={`${scope}:${group.agentUuid}`}
        group={group}
        executionsByConnection={executionsByConnection}
        nowMs={nowMs}
        expanded={expandedAgents.has(`${scope}:${group.agentUuid}`)}
        onToggle={() => toggleAgent(scope, group.agentUuid)}
      />
    ));

  const sections = roster.sections;
  const workgroupsBlocked = roster.workgroupsBlocked;

  return (
    <div className="flex flex-col gap-3">
      {/* Search: filters agent name / host / cwd. Empty sections disappear. */}
      <div className="relative">
        <Search
          className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("searchPlaceholder")}
          aria-label={t("searchAria")}
          className="h-8 pl-7 text-[12px]"
        />
      </div>

      <RosterModeSwitch mode={mode} onChange={changeMode} />

      {onlineCount === 0 && !query && <DaemonConnectCta variant="compact" />}

      {workgroupsBlocked === "loading" && (
        <p className="px-1 py-2 text-[12px] text-muted-foreground">
          {t("workgroupsLoading")}
        </p>
      )}

      {workgroupsBlocked === "error" && (
        <div className="flex flex-col gap-2 rounded-lg border border-[#EBD9C4] bg-[#FFF9F2] px-3 py-2.5 dark:border-[#3a2f1a] dark:bg-[#2a2113]">
          <p className="text-[12px] text-[#B45309] dark:text-[#E0A34E]">
            {t("workgroupsError")}
          </p>
          <button
            type="button"
            onClick={retryWorkgroups}
            className="inline-flex items-center gap-1.5 self-start text-[12px] font-medium text-primary hover:underline"
          >
            <RotateCw className="h-3.5 w-3.5" aria-hidden />
            {t("retry")}
          </button>
        </div>
      )}

      {workgroupsBlocked === null &&
        (mode === "all" ? (
          filteredGroups.length > 0 ? (
            <div className="flex flex-col gap-5">
              {renderGroups(filteredGroups, "all")}
            </div>
          ) : (
            query && (
              <p className="px-1 py-2 text-[12px] text-muted-foreground">
                {t("noResults", { query })}
              </p>
            )
          )
        ) : sections.length > 0 ? (
          <div className="flex flex-col gap-4">
            {sections.map((section) => {
              const label = sectionLabel(section);
              const collapseKey = `${mode}:${section.key}`;
              const expanded = !collapsedSections.has(collapseKey);
              return (
                <div key={collapseKey} className="flex flex-col gap-2.5">
                  <RosterSectionHeader
                    label={label}
                    count={section.agentCount}
                    expanded={expanded}
                    onToggle={() => toggleSection(collapseKey)}
                  />
                  {expanded && (
                    <div className="flex flex-col gap-5 pl-1">
                      {renderGroups(section.groups, collapseKey)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          query && (
            <p className="px-1 py-2 text-[12px] text-muted-foreground">
              {t("noResults", { query })}
            </p>
          )
        ))}
    </div>
  );
}
