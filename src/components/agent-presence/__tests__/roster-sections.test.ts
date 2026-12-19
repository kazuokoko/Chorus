// Unit tests for the pure grouped-roster logic (`buildRosterSections`,
// `filterRosterGroups`). Framework-agnostic — no React, no i18n, no fetching —
// so the four segmented-switch modes, the "Ungrouped"-last rule, multi-project
// agents, status splitting and search pruning are all asserted directly.

import { describe, it, expect } from "vitest";
import {
  ALL_SECTION_KEY,
  STATUS_SECTION_KEYS,
  UNGROUPED_SECTION_KEY,
  buildRosterSections,
  clientTypeSectionKey,
  filterRosterGroups,
  findSectionForAgent,
  matchesRosterQuery,
  normalizeRosterQuery,
  workgroupSectionKey,
  type AgentWorkgroupMap,
  type RosterWorkgroupsState,
} from "../roster-sections";
import type { AgentInstanceGroup } from "../instance-group";
import type { ConnectionView } from "../types";

const NOW = "2026-07-01T09:00:00.000Z";

function conn(overrides: Partial<ConnectionView> & { uuid: string }): ConnectionView {
  return {
    agentUuid: "agent-1",
    agentName: "Alpha",
    ownerUuid: null,
    clientType: "claude_code",
    clientVersion: "0.12.0",
    host: "host-1",
    cwd: "/home/u/dev/chorus",
    startedAt: NOW,
    status: "online",
    effectiveStatus: "online",
    connectedAt: NOW,
    lastSeenAt: NOW,
    disconnectedAt: null,
    ...overrides,
  };
}

// Minimal AgentInstanceGroup builder — mirrors the shape produced by
// `groupConnectionsByAgent` (onlineCount / multiHost / singleHost derived from
// the connections) without depending on its sort order.
function group(connections: ConnectionView[]): AgentInstanceGroup {
  const hosts = new Set(connections.map((c) => c.host));
  const multiHost = hosts.size > 1;
  return {
    agentUuid: connections[0].agentUuid,
    agentName: connections[0].agentName,
    clientType: connections[0].clientType,
    connections,
    onlineCount: connections.filter((c) => c.effectiveStatus === "online").length,
    multiHost,
    singleHost: multiHost ? undefined : connections[0].host,
  };
}

const READY_EMPTY: RosterWorkgroupsState = { state: "ready", byAgent: {} };
const LOADING: RosterWorkgroupsState = { state: "loading" };
const ERROR: RosterWorkgroupsState = { state: "error" };

function ready(byAgent: AgentWorkgroupMap): RosterWorkgroupsState {
  return { state: "ready", byAgent };
}

describe("buildRosterSections — all mode", () => {
  it("returns one flat section over the full roster (online + offline)", () => {
    const groups = [
      group([conn({ uuid: "c1", agentUuid: "a1", agentName: "Alpha" })]),
      group([
        conn({
          uuid: "c2",
          agentUuid: "a2",
          agentName: "Beta",
          effectiveStatus: "offline",
          status: "offline",
          disconnectedAt: NOW,
        }),
      ]),
    ];

    const result = buildRosterSections({ groups, mode: "all", workgroups: READY_EMPTY });

    expect(result.mode).toBe("all");
    expect(result.workgroupsBlocked).toBeNull();
    expect(result.sections).toHaveLength(1);
    const [section] = result.sections;
    expect(section.key).toBe(ALL_SECTION_KEY);
    expect(section.kind).toBe("all");
    expect(section.groups.map((g) => g.agentUuid)).toEqual(["a1", "a2"]);
    expect(section.agentCount).toBe(2);
    expect(section.connectionCount).toBe(2);
    expect(result.agentCount).toBe(2);
    expect(result.connectionCount).toBe(2);
  });

  it("returns no sections for an empty roster (caller keeps the daemon-connect CTA)", () => {
    const result = buildRosterSections({ groups: [], mode: "all", workgroups: READY_EMPTY });
    expect(result.sections).toEqual([]);
    expect(result.agentCount).toBe(0);
    expect(result.connectionCount).toBe(0);
  });
});

describe("buildRosterSections — status mode", () => {
  it("puts Online before Offline and narrows each section to its status", () => {
    // a1 is fully online, a2 fully offline, a3 has one instance of each.
    const groups = [
      group([conn({ uuid: "c1", agentUuid: "a1", agentName: "Alpha" })]),
      group([
        conn({
          uuid: "c2",
          agentUuid: "a2",
          agentName: "Beta",
          effectiveStatus: "offline",
          status: "offline",
        }),
      ]),
      group([
        conn({ uuid: "c3", agentUuid: "a3", agentName: "Gamma", host: "host-1" }),
        conn({
          uuid: "c4",
          agentUuid: "a3",
          agentName: "Gamma",
          host: "host-2",
          effectiveStatus: "offline",
          status: "offline",
        }),
      ]),
    ];

    const result = buildRosterSections({ groups, mode: "status", workgroups: LOADING });

    // Workgroup state is irrelevant to status mode → never blocked.
    expect(result.workgroupsBlocked).toBeNull();
    expect(result.sections.map((s) => s.key)).toEqual([
      STATUS_SECTION_KEYS.online,
      STATUS_SECTION_KEYS.offline,
    ]);
    const [online, offline] = result.sections;
    expect(online.status).toBe("online");
    expect(offline.status).toBe("offline");
    // Online section: a1 + a3's online instance only.
    expect(online.groups.map((g) => g.agentUuid)).toEqual(["a1", "a3"]);
    const gammaOnline = online.groups.find((g) => g.agentUuid === "a3")!;
    expect(gammaOnline.connections.map((c) => c.uuid)).toEqual(["c3"]);
    expect(gammaOnline.onlineCount).toBe(1);
    // Narrowing recomputes the host flag: only one host remains.
    expect(gammaOnline.multiHost).toBe(false);
    expect(gammaOnline.singleHost).toBe("host-1");
    // Offline section: a2 + a3's offline instance, with onlineCount 0.
    expect(offline.groups.map((g) => g.agentUuid)).toEqual(["a2", "a3"]);
    const gammaOffline = offline.groups.find((g) => g.agentUuid === "a3")!;
    expect(gammaOffline.connections.map((c) => c.uuid)).toEqual(["c4"]);
    expect(gammaOffline.onlineCount).toBe(0);
    // Multi-status agents count once at the result level.
    expect(result.agentCount).toBe(3);
    expect(result.connectionCount).toBe(4);
  });

  it("omits an empty status section", () => {
    const groups = [group([conn({ uuid: "c1", agentUuid: "a1", agentName: "Alpha" })])];
    const result = buildRosterSections({ groups, mode: "status", workgroups: READY_EMPTY });
    expect(result.sections.map((s) => s.key)).toEqual([STATUS_SECTION_KEYS.online]);
  });
});

describe("buildRosterSections — clientType mode", () => {
  it("creates one section per client type, busiest first with a stable tie-break", () => {
    const groups = [
      group([conn({ uuid: "c1", agentUuid: "a1", agentName: "A", clientType: "codex" })]),
      group([conn({ uuid: "c2", agentUuid: "a2", agentName: "B", clientType: "claude_code" })]),
      group([conn({ uuid: "c3", agentUuid: "a3", agentName: "C", clientType: "claude_code" })]),
      group([conn({ uuid: "c4", agentUuid: "a4", agentName: "D", clientType: "agy" })]),
    ];

    const result = buildRosterSections({ groups, mode: "clientType", workgroups: LOADING });

    expect(result.workgroupsBlocked).toBeNull();
    expect(result.sections.map((s) => s.clientType)).toEqual([
      "claude_code",
      "agy",
      "codex",
    ]);
    expect(result.sections.map((s) => s.key)).toEqual([
      clientTypeSectionKey("claude_code"),
      clientTypeSectionKey("agy"),
      clientTypeSectionKey("codex"),
    ]);
    expect(result.sections[0].agentCount).toBe(2);
    expect(result.sections[1].agentCount).toBe(1);
    expect(result.sections[1].kind).toBe("clientType");
  });

  it("keeps an unknown/blank client type in its own stable section", () => {
    const groups = [
      group([conn({ uuid: "c1", agentUuid: "a1", agentName: "A", clientType: "" })]),
      group([conn({ uuid: "c2", agentUuid: "a2", agentName: "B", clientType: "browser" })]),
    ];
    const result = buildRosterSections({ groups, mode: "clientType", workgroups: READY_EMPTY });
    expect(result.sections.map((s) => s.clientType)).toEqual(["", "browser"]);
    // Both sections have one agent → tie-break on the raw type string ("<browser").
    expect(result.sections.map((s) => s.key)).toEqual([
      clientTypeSectionKey(""),
      clientTypeSectionKey("browser"),
    ]);
  });
});

describe("buildRosterSections — workgroup mode", () => {
  const groups = [
    group([conn({ uuid: "c1", agentUuid: "a1", agentName: "Alpha" })]),
    group([conn({ uuid: "c2", agentUuid: "a2", agentName: "Beta" })]),
    group([conn({ uuid: "c3", agentUuid: "a3", agentName: "Gamma" })]),
  ];
  // Alpha → projects P2 + P1 (multi-group), Beta → P1, Gamma → none.
  const workgroups = ready({
    a1: [
      { projectUuid: "p2", projectName: "Zeta" },
      { projectUuid: "p1", projectName: "Alpha project" },
    ],
    a2: [{ projectUuid: "p1", projectName: "Alpha project" }],
  });

  it("sorts workgroups by name, repeats multi-group agents, and puts Ungrouped last", () => {
    const result = buildRosterSections({ groups, mode: "workgroup", workgroups });

    expect(result.workgroupsBlocked).toBeNull();
    expect(result.sections.map((s) => s.kind)).toEqual([
      "workgroup",
      "workgroup",
      "ungrouped",
    ]);
    expect(result.sections.map((s) => s.projectName)).toEqual([
      "Alpha project",
      "Zeta",
      null,
    ]);
    expect(result.sections.map((s) => s.key)).toEqual([
      workgroupSectionKey("p1"),
      workgroupSectionKey("p2"),
      UNGROUPED_SECTION_KEY,
    ]);
    // p1 → Alpha + Beta, p2 → Alpha only, ungrouped → Gamma only.
    expect(result.sections[0].groups.map((g) => g.agentUuid)).toEqual(["a1", "a2"]);
    expect(result.sections[1].groups.map((g) => g.agentUuid)).toEqual(["a1"]);
    expect(result.sections[2].groups.map((g) => g.agentUuid)).toEqual(["a3"]);
    // Multi-group agents are counted once at the result level.
    expect(result.agentCount).toBe(3);
  });

  it("dedups a malformed payload that repeats the same project for one agent", () => {
    const result = buildRosterSections({
      groups: [groups[0]],
      mode: "workgroup",
      workgroups: ready({
        a1: [
          { projectUuid: "p1", projectName: "Alpha project" },
          { projectUuid: "p1", projectName: "Alpha project" },
        ],
      }),
    });
    expect(result.sections).toHaveLength(1);
    expect(result.sections[0].groups.map((g) => g.agentUuid)).toEqual(["a1"]);
  });

  it("falls back to Ungrouped when an agent's workgroup list is empty or blank", () => {
    const result = buildRosterSections({
      groups,
      mode: "workgroup",
      workgroups: ready({ a1: [], a2: [{ projectUuid: "", projectName: "" }] }),
    });
    // a1 (empty) + a2 (blank uuid) + a3 (absent) → everyone ungrouped.
    expect(result.sections).toHaveLength(1);
    expect(result.sections[0].kind).toBe("ungrouped");
    expect(result.sections[0].groups.map((g) => g.agentUuid)).toEqual(["a1", "a2", "a3"]);
  });

  it("never guesses a grouping while the aggregate is loading or failed", () => {
    for (const state of [LOADING, ERROR]) {
      const result = buildRosterSections({ groups, mode: "workgroup", workgroups: state });
      expect(result.sections).toEqual([]);
      expect(result.workgroupsBlocked).toBe(state.state);
      expect(result.agentCount).toBe(0);
    }
    // ...and the other modes stay unaffected by the same state.
    const all = buildRosterSections({ groups, mode: "all", workgroups: ERROR });
    expect(all.sections).toHaveLength(1);
    expect(all.workgroupsBlocked).toBeNull();
  });
});

describe("search filtering", () => {
  const groups = [
    group([conn({ uuid: "c1", agentUuid: "a1", agentName: "Build Agent", cwd: "/ws/alpha" })]),
    group([
      conn({
        uuid: "c2",
        agentUuid: "a2",
        agentName: "Review Agent",
        host: "mac-studio",
        cwd: "/ws/beta",
      }),
    ]),
  ];

  it("normalizes the query", () => {
    expect(normalizeRosterQuery("  Build  ")).toBe("build");
    expect(normalizeRosterQuery(null)).toBe("");
    expect(normalizeRosterQuery(undefined)).toBe("");
  });

  it("matches agent name, host and cwd (case-insensitively)", () => {
    expect(matchesRosterQuery(groups[0], "build")).toBe(true);
    expect(matchesRosterQuery(groups[1], "BUILD")).toBe(false);
    expect(matchesRosterQuery(groups[1], "mac-studio")).toBe(true);
    expect(matchesRosterQuery(groups[1], "/ws/beta")).toBe(true);
    expect(matchesRosterQuery(groups[0], "")).toBe(true);
  });

  it("keeps all of a matched agent's instances and drops non-matching agents", () => {
    const multi = group([
      conn({ uuid: "c3", agentUuid: "a3", agentName: "Multi", cwd: "/ws/alpha" }),
      conn({ uuid: "c4", agentUuid: "a3", agentName: "Multi", cwd: "/ws/other", host: "h2" }),
    ]);
    const filtered = filterRosterGroups([...groups, multi], "alpha");
    expect(filtered.map((g) => g.agentUuid)).toEqual(["a1", "a3"]);
    expect(filtered[1].connections).toHaveLength(2);
  });

  it("returns a copy for an empty query and prunes empty sections when composed with buildRosterSections", () => {
    expect(filterRosterGroups(groups, "")).not.toBe(groups);
    const filtered = filterRosterGroups(groups, "review");
    const result = buildRosterSections({
      groups: filtered,
      mode: "clientType",
      workgroups: ready({}),
    });
    // Only the client type of the surviving agent remains.
    expect(result.sections).toHaveLength(1);
    expect(result.sections[0].groups.map((g) => g.agentUuid)).toEqual(["a2"]);
    expect(result.agentCount).toBe(1);
  });
});

describe("findSectionForAgent", () => {
  it("returns the first section containing the agent, else null", () => {
    const groups = [group([conn({ uuid: "c1", agentUuid: "a1", agentName: "Alpha" })])];
    const result = buildRosterSections({
      groups,
      mode: "workgroup",
      workgroups: ready({ a1: [{ projectUuid: "p1", projectName: "One" }] }),
    });
    expect(findSectionForAgent(result.sections, "a1")?.key).toBe(workgroupSectionKey("p1"));
    expect(findSectionForAgent(result.sections, "missing")).toBeNull();
  });
});
