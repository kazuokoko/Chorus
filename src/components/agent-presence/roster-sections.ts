// Pure roster sectioning + search filtering for the grouped presence popup.
//
// The popup roster can be shown in four modes (segmented switch, one at a time):
//   - "all"        → one flat section containing the full roster
//   - "workgroup"  → one section per Settings → Teams agent team the agent
//                    belongs to ("Nhóm làm việc"), plus a trailing "Ungrouped"
//                    section for agents that belong to no team
//   - "clientType" → one section per daemon client type (claude_code, codex…)
//   - "status"     → Online / Offline, online first
//
// Every mode is computed over the FULL roster (online + offline connections);
// the trigger's "N online" count stays online-only and is NOT derived here.
//
// Rules locked by the tech design (see proposal 4d3c954b / tech design
// "Thiết kế: dữ liệu và contract cho roster có nhóm"):
//   - "Ungrouped" always sorts last (workgroup mode).
//   - An agent that belongs to several teams appears in EVERY applicable
//     section (counts therefore sum to more than the number of agents); an agent
//     is never duplicated inside a single section (the workgroup map is keyed by
//     teamUuid, dedup happens server-side).
//   - Status mode splits an agent's connections by `effectiveStatus`, so one
//     agent with both an online and an offline instance legitimately appears in
//     both sections — each section only lists the instances of that status.
//   - Workgroup mode depends on the aggregate `agentUuid -> workgroups[]`
//     endpoint; while it is loading/failed the mode is "blocked" and yields no
//     sections (the caller renders a local loading/error line) — the other modes
//     are unaffected.
//
// Everything here is framework-agnostic (no React, no i18n, no fetching) so it
// is unit-testable and shared by the UI task that renders the sections. The UI
// resolves section LABELS from `kind` + the section's team/clientType/status
// fields through i18n; this module never returns user-visible strings.

import type { AgentInstanceGroup } from "./instance-group";

// ===== Types =====

/** The four segmented-switch modes. */
export type RosterGroupMode = "all" | "workgroup" | "clientType" | "status";

/**
 * One Settings agent team an agent belongs to, as returned by
 * `GET /api/agent-connections/workgroups` (see agent-workgroup.service.ts).
 * Kept structurally identical to the server projection so the client can pass
 * the response straight through without a mapping layer.
 */
export interface AgentWorkgroup {
  teamUuid: string;
  teamName: string;
}

/** `agentUuid -> workgroups[]` — the aggregate endpoint's payload. */
export type AgentWorkgroupMap = Record<string, AgentWorkgroup[]>;

/**
 * Load state of the workgroup aggregate. Only workgroup mode reads it; the
 * other three modes are computed from the connection roster alone, so a slow or
 * failed aggregate can never degrade them.
 */
export type RosterWorkgroupsState =
  | { state: "ready"; byAgent: AgentWorkgroupMap }
  | { state: "loading" }
  | { state: "error" };

/** WHAT a section is keyed by; the UI turns this into a localized label. */
export type RosterSectionKind =
  | "all"
  | "workgroup"
  | "clientType"
  | "status"
  | "ungrouped";

/**
 * One rendered section. `key` is stable across refreshes (React key + the
 * collapse-state identity) and is derived only from the section's discriminator,
 * never from array order.
 */
export interface RosterSection {
  key: string;
  kind: RosterSectionKind;
  // Set only for kind "workgroup" / "ungrouped".
  teamUuid: string | null;
  teamName: string | null;
  // Set only for kind "clientType" — raw clientType string (UI resolves label).
  clientType: string | null;
  // Set only for kind "status".
  status: "online" | "offline" | null;
  // The agent groups rendered inside this section, in the caller's (already
  // deterministic) order. Never empty — empty sections are dropped.
  groups: AgentInstanceGroup[];
  // Convenience counts for the section header ("3 agents · 5 instances").
  agentCount: number;
  connectionCount: number;
}

export interface BuildRosterSectionsInput {
  /** Full roster, grouped per agent (online + offline). */
  groups: readonly AgentInstanceGroup[];
  mode: RosterGroupMode;
  /**
   * Workgroup aggregate state. Required (may be `{ state: "loading" }`) so
   * workgroup mode can never silently render every agent as "Ungrouped".
   */
  workgroups: RosterWorkgroupsState;
}

export interface RosterSectionsResult {
  mode: RosterGroupMode;
  sections: RosterSection[];
  /** Distinct agents represented across the sections (multi-group agents count once). */
  agentCount: number;
  /** Distinct agent instances (connections) represented across the sections. */
  connectionCount: number;
  /**
   * Workgroup mode only: "loading" | "error" while the aggregate is not ready
   * (sections are then empty and the caller shows a local status line), else null.
   */
  workgroupsBlocked: "loading" | "error" | null;
}

// Stable keys for the singleton sections.
export const ALL_SECTION_KEY = "all";
export const UNGROUPED_SECTION_KEY = "ungrouped";
export const STATUS_SECTION_KEYS = {
  online: "status:online",
  offline: "status:offline",
} as const;

/** Section key for one client type; blank type keeps a stable `clientType:` key. */
export function clientTypeSectionKey(clientType: string): string {
  return `clientType:${clientType}`;
}

/** Section key for one workgroup. */
export function workgroupSectionKey(teamUuid: string): string {
  return `workgroup:${teamUuid}`;
}

// ===== Search filtering =====

// Locale-stable lowercase comparison key used for both query matching and
// section ordering ("en-US" avoids Turkish dotless-i surprises in `toLowerCase`).
function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Normalize a free-text roster query: trim + lowercase. An empty result means
 * "no active search" (every group matches).
 */
export function normalizeRosterQuery(query: string | null | undefined): string {
  return (query ?? "").trim().toLocaleLowerCase("en-US");
}

/**
 * Does this agent group match the roster search? Matching is at AGENT
 * granularity over the fields the PRD calls out — agent name, host, and cwd —
 * so an agent found by its name still shows all of its instances, and an agent
 * found by a path shows its identity rows. Pure; an empty query matches all.
 */
export function matchesRosterQuery(
  group: AgentInstanceGroup,
  query: string | null | undefined,
): boolean {
  const needle = normalizeRosterQuery(query);
  if (!needle) return true;
  const name = (group.agentName ?? "").toLocaleLowerCase("en-US");
  if (name.includes(needle)) return true;
  return group.connections.some((connection) => {
    const host = (connection.host ?? "").toLocaleLowerCase("en-US");
    const cwd = (connection.cwd ?? "").toLocaleLowerCase("en-US");
    return host.includes(needle) || cwd.includes(needle);
  });
}

/**
 * Filter the roster groups by query, preserving order. Groups that match no
 * query term are dropped; because sections are built FROM the filtered groups,
 * a section with zero matches disappears for free (PRD: "ẩn section có 0 kết
 * quả khớp"). Pure.
 */
export function filterRosterGroups(
  groups: readonly AgentInstanceGroup[],
  query: string | null | undefined,
): AgentInstanceGroup[] {
  const needle = normalizeRosterQuery(query);
  if (!needle) return [...groups];
  return groups.filter((group) => matchesRosterQuery(group, needle));
}

// ===== Section builders =====

function sectionCounts(groups: readonly AgentInstanceGroup[]): {
  connectionCount: number;
} {
  return {
    connectionCount: groups.reduce((total, group) => total + group.connections.length, 0),
  };
}

function makeSection(
  input: Pick<RosterSection, "key" | "kind" | "teamUuid" | "teamName" | "clientType" | "status">,
  groups: AgentInstanceGroup[],
): RosterSection {
  return {
    ...input,
    groups,
    agentCount: groups.length,
    ...sectionCounts(groups),
  };
}

/**
 * Narrow one agent group to a single status: keep only that status's
 * connections and recompute the host-conditional flags so the header still
 * shows the right host/rows for the narrowed set. Returns null when the agent
 * has no connection of that status (it then belongs to the other section only).
 *
 * `onlineCount` becomes "all remaining connections are online" for online, and
 * 0 for offline — matching `groupConnectionsByAgent`'s definition.
 */
function narrowGroupToStatus(
  group: AgentInstanceGroup,
  status: "online" | "offline",
): AgentInstanceGroup | null {
  const connections = group.connections.filter(
    (connection) => connection.effectiveStatus === status,
  );
  if (connections.length === 0) return null;
  const hosts = new Set(connections.map((connection) => connection.host));
  const multiHost = hosts.size > 1;
  return {
    ...group,
    connections,
    onlineCount: status === "online" ? connections.length : 0,
    multiHost,
    singleHost: multiHost ? undefined : connections[0].host,
  };
}

function uniqueByKey<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = keyOf(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

// Workgroup mode: one section per Settings agent team the agent belongs to, plus the
// trailing "Ungrouped" section. Agents without any team land in
// "Ungrouped"; an agent with several teams lands in each of them.
function buildWorkgroupSections(
  groups: readonly AgentInstanceGroup[],
  byAgent: AgentWorkgroupMap,
): RosterSection[] {
  const buckets = new Map<
    string,
    { teamUuid: string; teamName: string; groups: AgentInstanceGroup[] }
  >();
  const ungrouped: AgentInstanceGroup[] = [];

  for (const group of groups) {
    // Dedup by teamUuid per agent: the endpoint already dedups, but a
    // defensive dedup here keeps a malformed payload from rendering an agent
    // twice inside the same section.
    const memberships = uniqueByKey(
      (byAgent[group.agentUuid] ?? []).filter(
        (workgroup) => typeof workgroup?.teamUuid === "string" && workgroup.teamUuid.length > 0,
      ),
      (workgroup) => workgroup.teamUuid,
    );
    if (memberships.length === 0) {
      ungrouped.push(group);
      continue;
    }
    for (const membership of memberships) {
      const bucket = buckets.get(membership.teamUuid);
      if (bucket) {
        bucket.groups.push(group);
      } else {
        buckets.set(membership.teamUuid, {
          teamUuid: membership.teamUuid,
          teamName: membership.teamName ?? "",
          groups: [group],
        });
      }
    }
  }

  const sorted = [...buckets.values()].sort(
    (a, b) =>
      compareText(
        a.teamName.toLocaleLowerCase("en-US"),
        b.teamName.toLocaleLowerCase("en-US"),
      ) || compareText(a.teamUuid, b.teamUuid),
  );

  const sections = sorted.map((bucket) =>
    makeSection(
      {
        key: workgroupSectionKey(bucket.teamUuid),
        kind: "workgroup",
        teamUuid: bucket.teamUuid,
        teamName: bucket.teamName,
        clientType: null,
        status: null,
      },
      bucket.groups,
    ),
  );

  // "Ungrouped" is ALWAYS last — never sorted among the teams.
  if (ungrouped.length > 0) {
    sections.push(
      makeSection(
        {
          key: UNGROUPED_SECTION_KEY,
          kind: "ungrouped",
          teamUuid: null,
          teamName: null,
          clientType: null,
          status: null,
        },
        ungrouped,
      ),
    );
  }
  return sections;
}

// Client-type mode: one section per `clientType`, busiest first (a stable,
// data-driven order — ties break on the raw type string so refreshes never jump).
function buildClientTypeSections(groups: readonly AgentInstanceGroup[]): RosterSection[] {
  const buckets = new Map<string, AgentInstanceGroup[]>();
  for (const group of groups) {
    const clientType = group.clientType ?? "";
    const bucket = buckets.get(clientType);
    if (bucket) bucket.push(group);
    else buckets.set(clientType, [group]);
  }
  return [...buckets.entries()]
    .map(([clientType, bucketGroups]) => ({ clientType, groups: bucketGroups }))
    .sort(
      (a, b) =>
        b.groups.length - a.groups.length || compareText(a.clientType, b.clientType),
    )
    .map((bucket) =>
      makeSection(
        {
          key: clientTypeSectionKey(bucket.clientType),
          kind: "clientType",
          teamUuid: null,
          teamName: null,
          clientType: bucket.clientType,
          status: null,
        },
        bucket.groups,
      ),
    );
}

// Status mode: Online then Offline (PRD order). Each agent appears in every
// status it actually has an instance for, narrowed to that status's instances.
function buildStatusSections(groups: readonly AgentInstanceGroup[]): RosterSection[] {
  const online: AgentInstanceGroup[] = [];
  const offline: AgentInstanceGroup[] = [];
  for (const group of groups) {
    const onlineGroup = narrowGroupToStatus(group, "online");
    if (onlineGroup) online.push(onlineGroup);
    const offlineGroup = narrowGroupToStatus(group, "offline");
    if (offlineGroup) offline.push(offlineGroup);
  }
  const sections: RosterSection[] = [];
  if (online.length > 0) {
    sections.push(
      makeSection(
        {
          key: STATUS_SECTION_KEYS.online,
          kind: "status",
          teamUuid: null,
          teamName: null,
          clientType: null,
          status: "online",
        },
        online,
      ),
    );
  }
  if (offline.length > 0) {
    sections.push(
      makeSection(
        {
          key: STATUS_SECTION_KEYS.offline,
          kind: "status",
          teamUuid: null,
          teamName: null,
          clientType: null,
          status: "offline",
        },
        offline,
      ),
    );
  }
  return sections;
}

/**
 * Build the sections for one mode over the FULL roster (online + offline).
 *
 * Pure: no React, no i18n, no fetching, no mutation of the input. An empty
 * roster yields no sections (the caller keeps rendering the daemon-connect CTA,
 * exactly like the flat roster does today). Workgroup mode returns empty
 * sections + `workgroupsBlocked` while the aggregate is loading or failed.
 */
export function buildRosterSections(
  input: BuildRosterSectionsInput,
): RosterSectionsResult {
  const { groups, mode, workgroups } = input;

  if (groups.length === 0) {
    return {
      mode,
      sections: [],
      agentCount: 0,
      connectionCount: 0,
      workgroupsBlocked: null,
    };
  }

  let sections: RosterSection[];
  let workgroupsBlocked: "loading" | "error" | null = null;

  switch (mode) {
    case "all":
      sections = [
        makeSection(
          {
            key: ALL_SECTION_KEY,
            kind: "all",
            teamUuid: null,
            teamName: null,
            clientType: null,
            status: null,
          },
          [...groups],
        ),
      ];
      break;
    case "workgroup":
      if (workgroups.state !== "ready") {
        // Not ready: do NOT guess a grouping (never label everyone "Ungrouped").
        sections = [];
        workgroupsBlocked = workgroups.state;
      } else {
        sections = buildWorkgroupSections(groups, workgroups.byAgent);
      }
      break;
    case "clientType":
      sections = buildClientTypeSections(groups);
      break;
    case "status":
      sections = buildStatusSections(groups);
      break;
  }

  const distinctAgents = new Set<string>();
  const distinctConnections = new Set<string>();
  for (const section of sections) {
    for (const group of section.groups) {
      distinctAgents.add(group.agentUuid);
      for (const connection of group.connections) distinctConnections.add(connection.uuid);
    }
  }

  return {
    mode,
    sections,
    agentCount: distinctAgents.size,
    connectionCount: distinctConnections.size,
    workgroupsBlocked,
  };
}

/**
 * Which section should a given agent appear in when the roster highlights a
 * searched/selected agent? Returns the first section (in render order) that
 * contains the agent, or null. Useful for auto-expanding the right section after
 * a search. Pure.
 */
export function findSectionForAgent(
  sections: readonly RosterSection[],
  agentUuid: string,
): RosterSection | null {
  return (
    sections.find((section) => section.groups.some((group) => group.agentUuid === agentUuid)) ??
    null
  );
}
