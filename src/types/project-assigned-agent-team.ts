import type { AgentTeamRole } from "@/lib/agent-team-roles";

export interface ProjectAssignedAgentTeamMember {
  agentUuid: string;
  agentName: string;
  role: AgentTeamRole;
}

export interface ProjectAssignedAgentTeamDto {
  uuid: string;
  projectUuid: string;
  teamUuid: string;
  name: string;
  description: string;
  ownerUuid: string;
  assignedByUuid: string | null;
  createdAt: string;
  members: ProjectAssignedAgentTeamMember[];
}
