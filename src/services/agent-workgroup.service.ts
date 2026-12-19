// src/services/agent-workgroup.service.ts
// Aggregate read service behind the grouped presence roster:
// `agentUuid -> workgroups[]` in ONE bounded round-trip (no N+1 per agent).
//
// WHY this exists: `ConnectionView` (GET /api/agent-connections) carries the
// daemon identity only — it has no project/team information. The roster popup
// therefore cannot derive "which working group (Nhóm làm việc) is this agent in"
// without either calling `/api/projects` + `/api/projects/[uuid]/team` per agent
// (N+1) or having this pre-aggregated map. The popup fetches it ONCE on open and
// caches it for the session (see the presence UI task).
//
// A "workgroup" of an agent is the union of:
//   1. "Đang làm" — projects of the agent's ACTIVE daemon executions
//      (`DaemonExecution.status ∈ {running, queued}`). The execution row stores
//      (entityType, entityUuid), so the project is resolved from the target
//      entity (task / idea / proposal / document) — conversations
//      (`daemon_session`) have no project and are ignored.
//   2. "Team" — projects where the agent is a member of the owner's
//      `ProjectAgentTeam` (the per-project team config, NOT the project-level
//      `ProjectAssignedAgentTeam` allowlist). Membership is read from the row's
//      effective roles (snapshot ⊕ overrides), the same computation the team
//      API uses.
//
// Visibility mirrors `/api/agent-connections` exactly (and adds no permission
// bit):
//   - user / super_admin caller → agents the user OWNS (their personal roster)
//   - agent (API key) caller     → only that agent's own workgroups
// Every query is companyUuid-scoped, so no cross-tenant leakage is possible.
//
// Query budget (independent of the number of agents/connections):
//   1 × DaemonExecution  + ≤4 × entity tables (only kinds actually present)
//   + 1 × ProjectAgentTeam + 1 × Project. Nothing is queried per agent.

import { prisma } from "@/lib/prisma";
import { ACTIVE_EXECUTION_STATUSES } from "@/services/daemon-execution.service";
import { effectiveProjectTeamRoles } from "@/lib/project-team-roles";
import type { AuthContext } from "@/types/auth";

/** One working group shown as a roster section: { projectUuid, projectName }. */
export interface AgentWorkgroup {
  projectUuid: string;
  projectName: string;
}

/** `agentUuid -> workgroups[]` (deterministic order; agents with none are omitted). */
export type AgentWorkgroupsMap = Record<string, AgentWorkgroup[]>;

// Execution entity kinds that carry a project. `daemon_session` (ad-hoc
// conversation) is deliberately excluded — a conversation has no project.
const EXECUTION_PROJECT_ENTITY_TYPES = ["task", "idea", "proposal", "document"] as const;
type ExecutionProjectEntityType = (typeof EXECUTION_PROJECT_ENTITY_TYPES)[number];

// Auth subset the aggregate needs. Structurally satisfied by `AuthContext`, so
// routes pass their resolved auth through unchanged (same contract as
// `getVisibleExecutions`).
export type AgentWorkgroupAuth = Pick<
  AuthContext,
  "type" | "companyUuid" | "actorUuid" | "ownerUuid"
>;

// Locale-stable comparison so section order never depends on machine locale.
function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareWorkgroups(a: AgentWorkgroup, b: AgentWorkgroup): number {
  return (
    compareText(a.projectName.toLocaleLowerCase("en-US"), b.projectName.toLocaleLowerCase("en-US")) ||
    compareText(a.projectUuid, b.projectUuid)
  );
}

/**
 * Resolve the project uuid for a batch of execution rows: one query per entity
 * kind actually present (never per row). Mirrors the projectUuid mapping used by
 * the execution read projection: task/idea/proposal/document each carry their
 * own `projectUuid`. A row whose entity no longer resolves is skipped.
 *
 * @returns `entityType:entityUuid -> projectUuid` for resolvable rows.
 */
async function resolveExecutionProjectUuids(
  companyUuid: string,
  rows: readonly { entityType: string; entityUuid: string }[],
): Promise<Map<string, string>> {
  const byKind = new Map<ExecutionProjectEntityType, Set<string>>();
  for (const row of rows) {
    if (!(EXECUTION_PROJECT_ENTITY_TYPES as readonly string[]).includes(row.entityType)) continue;
    const kind = row.entityType as ExecutionProjectEntityType;
    const bucket = byKind.get(kind);
    if (bucket) bucket.add(row.entityUuid);
    else byKind.set(kind, new Set([row.entityUuid]));
  }

  const resolved = new Map<string, string>();
  const collect = (
    kind: ExecutionProjectEntityType,
    entities: readonly { uuid: string; projectUuid: string }[],
  ) => {
    for (const entity of entities) {
      if (!entity.projectUuid) continue;
      resolved.set(`${kind}:${entity.uuid}`, entity.projectUuid);
    }
  };

  const tasks = byKind.get("task");
  const ideas = byKind.get("idea");
  const proposals = byKind.get("proposal");
  const documents = byKind.get("document");

  // Run the (at most four) batched lookups together — they are independent.
  const [taskRows, ideaRows, proposalRows, documentRows] = await Promise.all([
    tasks
      ? prisma.task.findMany({
          where: { companyUuid, uuid: { in: [...tasks] } },
          select: { uuid: true, projectUuid: true },
        })
      : Promise.resolve([]),
    ideas
      ? prisma.idea.findMany({
          where: { companyUuid, uuid: { in: [...ideas] } },
          select: { uuid: true, projectUuid: true },
        })
      : Promise.resolve([]),
    proposals
      ? prisma.proposal.findMany({
          where: { companyUuid, uuid: { in: [...proposals] } },
          select: { uuid: true, projectUuid: true },
        })
      : Promise.resolve([]),
    documents
      ? prisma.document.findMany({
          where: { companyUuid, uuid: { in: [...documents] } },
          select: { uuid: true, projectUuid: true },
        })
      : Promise.resolve([]),
  ]);

  collect("task", taskRows);
  collect("idea", ideaRows);
  collect("proposal", proposalRows);
  collect("document", documentRows);
  return resolved;
}

/**
 * The agent uuids of a `ProjectAgentTeam` row, read from its effective roles —
 * the template snapshot with the project's per-role overrides applied, i.e. the
 * exact function the team API uses so the roster can never disagree with the
 * team panel. Malformed legacy JSON degrades to an empty membership instead of
 * failing the whole aggregate (a broken team row must not blank the roster).
 */
function teamMemberAgentUuids(snapshot: unknown, overrides: unknown): string[] {
  try {
    const roles = effectiveProjectTeamRoles(snapshot, overrides);
    return [
      ...new Set(
        Object.values(roles)
          .flat()
          .filter((agentUuid): agentUuid is string => typeof agentUuid === "string" && agentUuid.length > 0),
      ),
    ];
  } catch {
    // Legacy/hand-edited JSON that no longer satisfies the schema: degrade to a
    // best-effort union of every string in any role array (overrides win per
    // role key when the JSON is structurally readable). Never throw — a single
    // broken team row must not blank the whole roster.
    return tolerantTeamMemberUuids(overrides, snapshot);
  }
}

// Structural best-effort membership read used only when the strict schema path
// fails: per role key, overrides replace the snapshot value, exactly like
// `effectiveProjectTeamRoles`, but without validation.
function tolerantTeamMemberUuids(
  overrides: unknown,
  snapshot: unknown,
): string[] {
  const roleMap = (value: unknown): Record<string, unknown> =>
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const merged: Record<string, unknown> = { ...roleMap(snapshot), ...roleMap(overrides) };
  const members = new Set<string>();
  for (const roleMembers of Object.values(merged)) {
    if (!Array.isArray(roleMembers)) continue;
    for (const member of roleMembers) {
      if (typeof member === "string" && member.length > 0) members.add(member);
    }
  }
  return [...members];
}

/**
 * Build `agentUuid -> workgroups[]` for every agent visible to the caller.
 *
 * Owner scope (user/super_admin): the caller's owned agents. Self scope (agent
 * API key): only the calling agent. An agent appears under a project AT MOST
 * once (dedup by projectUuid across "đang làm" + "team"); an agent with several
 * projects appears in each of them, and an agent with none is simply absent from
 * the map (the UI renders it as "Ungrouped").
 *
 * Workgroups per agent are ordered by (projectName, projectUuid) so the UI's
 * sections are stable across calls.
 */
export async function listAgentWorkgroups(
  auth: AgentWorkgroupAuth,
): Promise<AgentWorkgroupsMap> {
  const companyUuid = auth.companyUuid;
  const selfScope = auth.type === "agent";
  // The personal roster + personal team config are keyed to the human owner:
  // the caller themselves for a user, the agent's owner for an agent key.
  const ownerUuid = selfScope ? auth.ownerUuid : auth.actorUuid;

  // 1. Projects the visible agents are actively working in.
  //    No liveness gate: "đang làm" is defined by the execution's active status,
  //    not by the connection's heartbeat (an offline reconcile ends active rows
  //    anyway, so this only widens the answer for a still-running peer instance).
  const executions = await prisma.daemonExecution.findMany({
    where: {
      companyUuid,
      status: { in: [...ACTIVE_EXECUTION_STATUSES] },
      entityType: { in: [...EXECUTION_PROJECT_ENTITY_TYPES] },
      ...(selfScope
        ? { agentUuid: auth.actorUuid }
        : { agent: { ownerUuid: auth.actorUuid } }),
    },
    select: { agentUuid: true, entityType: true, entityUuid: true },
  });
  const executionProjects = await resolveExecutionProjectUuids(companyUuid, executions);

  const projectUuidsByAgent = new Map<string, Set<string>>();
  const addProject = (agentUuid: string, projectUuid: string) => {
    const bucket = projectUuidsByAgent.get(agentUuid);
    if (bucket) bucket.add(projectUuid);
    else projectUuidsByAgent.set(agentUuid, new Set([projectUuid]));
  };
  for (const row of executions) {
    const projectUuid = executionProjects.get(`${row.entityType}:${row.entityUuid}`);
    if (projectUuid) addProject(row.agentUuid, projectUuid);
  }

  // 2. Projects where a visible agent is a member of the owner's project team.
  //    An agent key must have a resolvable owner to have any team context.
  const teams =
    ownerUuid === undefined
      ? []
      : await prisma.projectAgentTeam.findMany({
          where: { companyUuid, ownerUuid },
          select: { projectUuid: true, snapshot: true, overrides: true },
        });
  for (const team of teams) {
    const members = teamMemberAgentUuids(team.snapshot, team.overrides);
    for (const agentUuid of members) {
      // Self scope sees only its own memberships; owner scope already fetched
      // only this owner's teams, and membership is filtered to visible agents
      // in the projection step below.
      if (selfScope && agentUuid !== auth.actorUuid) continue;
      addProject(agentUuid, team.projectUuid);
    }
  }

  if (projectUuidsByAgent.size === 0) return {};

  // 3. Owner scope must not surface a team membership for an agent the caller
  //    does not own (a stale team row can reference a transferred agent).
  let visibleAgentUuids: Set<string>;
  if (selfScope) {
    visibleAgentUuids = new Set([auth.actorUuid]);
  } else {
    const agents = await prisma.agent.findMany({
      where: { companyUuid, ownerUuid: auth.actorUuid },
      select: { uuid: true },
    });
    visibleAgentUuids = new Set(agents.map((agent) => agent.uuid));
  }

  // 4. One batched name lookup for every referenced project.
  const allProjectUuids = [
    ...new Set([...projectUuidsByAgent.values()].flatMap((set) => [...set])),
  ];
  const projects = await prisma.project.findMany({
    where: { companyUuid, uuid: { in: allProjectUuids } },
    select: { uuid: true, name: true },
  });
  const projectNames = new Map(projects.map((project) => [project.uuid, project.name]));

  // 5. Project the map, dropping agents outside the caller's scope and projects
  //    that no longer resolve (deleted project → no phantom section).
  const result: AgentWorkgroupsMap = {};
  for (const [agentUuid, projectUuids] of projectUuidsByAgent) {
    if (!visibleAgentUuids.has(agentUuid)) continue;
    const workgroups: AgentWorkgroup[] = [];
    for (const projectUuid of projectUuids) {
      const projectName = projectNames.get(projectUuid);
      if (projectName === undefined) continue;
      workgroups.push({ projectUuid, projectName });
    }
    if (workgroups.length === 0) continue;
    result[agentUuid] = workgroups.sort(compareWorkgroups);
  }
  return result;
}
