// src/services/agent-workgroup.service.ts
// Aggregate read service behind the grouped presence roster:
// `agentUuid -> workgroups[]` in ONE bounded round-trip (no per-agent N+1).
//
// A roster "workgroup" is an Agent Team template configured by the owner under
// Settings → Teams. This is intentionally NOT derived from active executions or
// per-project team bindings: the popup is the owner's personal agent roster, so
// its grouping must match the owner-managed team templates they maintain in
// Settings. Project work can change frequently and per-project overrides are
// operational state, not the roster organization the owner asked for.
//
// Visibility mirrors `/api/agent-connections` exactly (and adds no permission
// bit):
//   - user / super_admin caller → agents the user OWNS (their personal roster)
//   - agent (API key) caller     → only that agent's own workgroups
// Every query is companyUuid-scoped, so no cross-tenant leakage is possible.
//
// Query budget: exactly 1 × AgentTeamMember query with the team name inlined,
// independent of the number of agents, teams, roles, or connections.

import { prisma } from "@/lib/prisma";
import type { AuthContext } from "@/types/auth";

/** One Agent Team shown as a roster section: { teamUuid, teamName }. */
export interface AgentWorkgroup {
  teamUuid: string;
  teamName: string;
}

/** `agentUuid -> workgroups[]` (deterministic order; agents with none are omitted). */
export type AgentWorkgroupsMap = Record<string, AgentWorkgroup[]>;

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
    compareText(a.teamName.toLocaleLowerCase("en-US"), b.teamName.toLocaleLowerCase("en-US")) ||
    compareText(a.teamUuid, b.teamUuid)
  );
}

/**
 * Build `agentUuid -> workgroups[]` for every agent visible to the caller.
 *
 * Owner scope (user/super_admin): the caller's owned agents. Self scope (agent
 * API key): only the calling agent. An agent appears under a team AT MOST once
 * even when it fills several roles in that team; an agent belonging to several
 * teams appears in each of them, and an agent with none is simply absent from
 * the map (the UI renders it as "Ungrouped").
 *
 * Workgroups per agent are ordered by (teamName, teamUuid) so the UI's sections
 * are stable across calls.
 *
 * ---
 * Xây dựng map `agentUuid -> workgroups[]` cho mọi agent caller được thấy.
 *
 * Phạm vi owner (user/super_admin): các agent thuộc sở hữu caller. Phạm vi self
 * (agent API key): chỉ chính agent đang gọi. Một agent chỉ xuất hiện trong một
 * team tối đa một lần kể cả khi giữ nhiều role; agent thuộc nhiều team sẽ xuất
 * hiện ở từng team, còn agent không thuộc team nào bị bỏ khỏi map (UI hiển thị
 * là "Ungrouped").
 *
 * @param auth - Auth context subset used for company and ownership scoping. /
 *   Subset của auth context dùng để giới hạn theo company và owner.
 * @returns Team memberships keyed by visible agent uuid. / Membership team
 *   được key theo uuid của agent caller được phép thấy.
 */
export async function listAgentWorkgroups(
  auth: AgentWorkgroupAuth,
): Promise<AgentWorkgroupsMap> {
  const selfScope = auth.type === "agent";
  // The personal roster + personal team templates are keyed to the human owner:
  // the caller themselves for a user, the agent's owner for an agent key.
  const ownerUuid = selfScope ? auth.ownerUuid : auth.actorUuid;
  if (!ownerUuid) return {};

  const memberships = await prisma.agentTeamMember.findMany({
    where: {
      team: { companyUuid: auth.companyUuid, ownerUuid },
      ...(selfScope
        ? { agentUuid: auth.actorUuid }
        : { agent: { companyUuid: auth.companyUuid, ownerUuid } }),
    },
    select: {
      agentUuid: true,
      team: { select: { uuid: true, name: true } },
    },
  });

  const teamUuidsByAgent = new Map<string, Map<string, string>>();
  for (const membership of memberships) {
    let teams = teamUuidsByAgent.get(membership.agentUuid);
    if (!teams) {
      teams = new Map<string, string>();
      teamUuidsByAgent.set(membership.agentUuid, teams);
    }
    teams.set(membership.team.uuid, membership.team.name);
  }

  const result: AgentWorkgroupsMap = {};
  for (const [agentUuid, teams] of teamUuidsByAgent) {
    result[agentUuid] = [...teams]
      .map(([teamUuid, teamName]) => ({ teamUuid, teamName }))
      .sort(compareWorkgroups);
  }
  return result;
}
