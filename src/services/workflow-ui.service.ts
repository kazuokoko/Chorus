// Server-side helper for enriching effective project workflows with agent
// identities and live online/offline status for board headers & task detail.

import { prisma } from "@/lib/prisma";
import { isEffectivelyOnline } from "@/services/daemon-connection.service";
import { getEffectiveWorkflow, serializeEffectiveWorkflow } from "@/services/workflow.service";
import type {
  AgentBindingTargetSummary,
  EffectiveWorkflowSnapshot,
  WorkflowBindingItem,
  WorkflowBindingSummary,
} from "@/lib/workflow-client";

export async function getProjectWorkflowWithBindings(
  companyUuid: string,
  projectUuid: string,
): Promise<{
  workflow: EffectiveWorkflowSnapshot;
  bindingSummaries: Record<string, WorkflowBindingSummary>;
}> {
  const effective = await getEffectiveWorkflow(companyUuid, projectUuid);
  const workflow = serializeEffectiveWorkflow(effective) as unknown as EffectiveWorkflowSnapshot;
  const bindings = workflow.bindings as readonly WorkflowBindingItem[];

  if (bindings.length === 0) {
    return { workflow, bindingSummaries: {} };
  }

  const instanceUuids = new Set<string>();
  const directAgentUuids = new Set<string>();
  for (const b of bindings) {
    if (b.primaryAgentInstanceUuid) instanceUuids.add(b.primaryAgentInstanceUuid);
    if (b.backupAgentInstanceUuid) instanceUuids.add(b.backupAgentInstanceUuid);
    if (b.primaryAgentUuid) directAgentUuids.add(b.primaryAgentUuid);
    if (b.backupAgentUuid) directAgentUuids.add(b.backupAgentUuid);
  }

  const instances = instanceUuids.size > 0
    ? await prisma.agentInstance.findMany({
        where: { companyUuid, uuid: { in: Array.from(instanceUuids) } },
        select: { uuid: true, agentUuid: true, host: true, cwd: true },
      })
    : [];

  const instanceMap = new Map(instances.map((inst) => [inst.uuid, inst]));
  const allAgentUuids = new Set<string>(directAgentUuids);
  for (const inst of instances) {
    allAgentUuids.add(inst.agentUuid);
  }

  const [agents, connections] = allAgentUuids.size > 0
    ? await Promise.all([
        prisma.agent.findMany({
          where: { companyUuid, uuid: { in: Array.from(allAgentUuids) } },
          select: { uuid: true, name: true },
        }),
        prisma.daemonConnection.findMany({
          where: { companyUuid, agentUuid: { in: Array.from(allAgentUuids) } },
          select: { agentUuid: true, agentInstanceUuid: true, status: true, lastSeenAt: true },
        }),
      ])
    : [[], []];

  const agentNameMap = new Map(agents.map((a) => [a.uuid, a.name]));
  const now = Date.now();
  const onlineAgentUuids = new Set<string>();
  const onlineInstanceUuids = new Set<string>();

  for (const conn of connections) {
    if (isEffectivelyOnline(conn.status, conn.lastSeenAt, now)) {
      onlineAgentUuids.add(conn.agentUuid);
      if (conn.agentInstanceUuid) {
        onlineInstanceUuids.add(conn.agentInstanceUuid);
      }
    }
  }

  const resolveTarget = (
    agentUuid: string | null,
    instanceUuid: string | null,
  ): AgentBindingTargetSummary | null => {
    if (instanceUuid) {
      const inst = instanceMap.get(instanceUuid);
      if (!inst) return null;
      return {
        kind: "agent_instance",
        agentUuid: inst.agentUuid,
        instanceUuid: inst.uuid,
        name: agentNameMap.get(inst.agentUuid) ?? inst.agentUuid,
        host: inst.host,
        cwd: inst.cwd,
        online: onlineInstanceUuids.has(inst.uuid),
      };
    }
    if (agentUuid) {
      const name = agentNameMap.get(agentUuid);
      if (!name) return null;
      return {
        kind: "agent",
        agentUuid,
        instanceUuid: null,
        name,
        host: null,
        cwd: null,
        online: onlineAgentUuids.has(agentUuid),
      };
    }
    return null;
  };

  const bindingSummaries: Record<string, WorkflowBindingSummary> = {};
  for (const b of bindings) {
    bindingSummaries[b.statusUuid] = {
      statusUuid: b.statusUuid,
      enabled: b.enabled,
      instructions: b.instructions ?? null,
      primary: resolveTarget(b.primaryAgentUuid, b.primaryAgentInstanceUuid),
      backup: resolveTarget(b.backupAgentUuid, b.backupAgentInstanceUuid),
    };
  }

  return { workflow, bindingSummaries };
}
