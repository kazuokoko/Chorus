import { getProjectStats } from "@/services/project.service";
import { getTrackerGroups } from "@/services/idea.service";
import { listActivitiesWithActorNames } from "@/services/activity.service";
import { listActiveRunsByProject } from "@/services/document-workflow.service";
import { requireProjectPageAccess } from "../access-guard";

export async function getDashboardData(projectUuid: string) {
  // Access gate: unauthenticated → /login, no project access → 404
  const { auth, project, accessLevel } = await requireProjectPageAccess(projectUuid);

  const [trackerData, stats, { activities }, activeRuns] = await Promise.all([
    getTrackerGroups(auth.companyUuid, projectUuid),
    getProjectStats(auth.companyUuid, projectUuid),
    listActivitiesWithActorNames({
      companyUuid: auth.companyUuid,
      projectUuid,
      skip: 0,
      take: 5,
    }),
    listActiveRunsByProject({ companyUuid: auth.companyUuid, projectUuid }),
  ]);

  return {
    project,
    accessLevel,
    trackerData,
    stats,
    activities,
    currentUserUuid: auth.actorUuid,
    activeRuns: activeRuns.map((run) => ({
      ...run,
      createdAt: run.createdAt.toISOString(),
      updatedAt: run.updatedAt.toISOString(),
    })),
  };
}
