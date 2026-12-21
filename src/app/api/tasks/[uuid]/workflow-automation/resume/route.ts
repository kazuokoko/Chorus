// src/app/api/tasks/[uuid]/workflow-automation/resume/route.ts
// Explicit project-editor recovery for a paused workflow automation circuit.

import type { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext, isUser } from "@/lib/auth";
import { requireEntityAccess } from "@/services/project-access.service";
import { getTaskByUuid } from "@/services/task.service";
import { resumeWorkflowAutomation } from "@/services/workflow-transition.service";

type RouteContext = { params: Promise<{ uuid: string }> };

export const POST = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    if (!isUser(auth) && auth.type !== "super_admin") {
      return errors.forbidden("Only project editors can resume workflow automation");
    }

    const { uuid: taskUuid } = await context.params;
    await requireEntityAccess(auth, "task", taskUuid, "editor");
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task) return errors.notFound("Task");

    const circuit = await resumeWorkflowAutomation({
      companyUuid: auth.companyUuid,
      projectUuid: task.projectUuid,
      taskUuid,
      actorType: auth.type,
      actorUuid: auth.actorUuid,
    });
    return success({ circuit });
  },
);
