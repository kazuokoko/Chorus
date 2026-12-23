import type { prisma } from "@/lib/prisma";

type CleanupDb = Omit<typeof prisma, "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends">;

/**
 * Remove project-scoped workflow statuses and transitions ahead of a
 * project-level delete, inside the caller's transaction. They reference the
 * project only through scopeUuid, so no cascade would ever remove them.
 */
export async function deleteWorkflowDataForProjects(
  tx: CleanupDb,
  companyUuid: string,
  projectUuids: string[],
): Promise<void> {
  if (projectUuids.length === 0) return;
  const projectScope = { companyUuid, scopeType: "project", scopeUuid: { in: projectUuids } };
  await tx.workflowTransition.deleteMany({ where: projectScope });
  await tx.workflowStatus.deleteMany({ where: projectScope });
}
