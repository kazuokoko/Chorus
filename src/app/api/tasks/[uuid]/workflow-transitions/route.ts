// src/app/api/tasks/[uuid]/workflow-transitions/route.ts
// Execute a validated directed workflow transition for a task.

import type { NextRequest } from "next/server";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { checkAgentPermission, getAuthContext, isAgent, isUser } from "@/lib/auth";
import { requireEntityAccess } from "@/services/project-access.service";
import { getTaskByUuid } from "@/services/task.service";
import {
  transitionTaskWorkflow,
  WORKFLOW_ACTOR_KINDS,
  WORKFLOW_TRANSITION_SOURCES,
  type WorkflowActorKind,
  type WorkflowTransitionSource,
} from "@/services/workflow-transition.service";

type RouteContext = { params: Promise<{ uuid: string }> };

export const POST = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    const denied = checkAgentPermission(auth, "task:write");
    if (denied) return denied;

    const { uuid: taskUuid } = await context.params;
    // Humans use the ordinary project-editor board authority. Bound/assignee
    // agents are authorized by the workflow service instead; they still need
    // existing project visibility and the task:write capability checked above.
    await requireEntityAccess(auth, "task", taskUuid, isAgent(auth) ? "viewer" : "editor");
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task) return errors.notFound("Task");

    const body = await parseBody<{
      targetStatusUuid?: string;
      transitionUuid?: string;
      expectedWorkflowStatusUuid?: string;
      actorKind?: WorkflowActorKind;
      source?: WorkflowTransitionSource;
      force?: boolean;
    }>(request);
    if (!body.targetStatusUuid) {
      return errors.validationError({ targetStatusUuid: "targetStatusUuid is required" });
    }

    const actorKind = body.actorKind ?? (isUser(auth) || auth.type === "super_admin" ? "human" : "workflow_agent");
    if (!WORKFLOW_ACTOR_KINDS.includes(actorKind)) {
      return errors.validationError({ actorKind: "Invalid workflow actor kind" });
    }
    if ((isUser(auth) || auth.type === "super_admin") && actorKind !== "human") {
      return errors.forbidden("Human actors must use actorKind=human");
    }
    if (isAgent(auth) && (actorKind === "human" || actorKind === "system")) {
      return errors.forbidden("Agent actors cannot use actorKind=human or actorKind=system");
    }

    const source = body.source ?? "task_api";
    if (!WORKFLOW_TRANSITION_SOURCES.includes(source)) {
      return errors.validationError({ source: "Invalid workflow transition source" });
    }
    if (source === "migration") {
      return errors.forbidden("Migration workflow transitions are internal system operations");
    }

    const result = await transitionTaskWorkflow({
      companyUuid: auth.companyUuid,
      projectUuid: task.projectUuid,
      taskUuid,
      targetStatusUuid: body.targetStatusUuid,
      transitionUuid: body.transitionUuid,
      expectedWorkflowStatusUuid: body.expectedWorkflowStatusUuid,
      actorType: auth.type,
      actorUuid: auth.actorUuid,
      actorKind,
      force: body.force,
      source,
    });
    return success(result);
  },
);
