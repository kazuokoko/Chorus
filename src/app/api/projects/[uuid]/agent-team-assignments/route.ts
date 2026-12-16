import type { NextRequest } from "next/server";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { checkAgentPermission, getAuthContext } from "@/lib/auth";
import { assignAgentTeam, listAssignedAgentTeams } from "@/services/project-assigned-agent-team.service";

type RouteContext = { params: Promise<{ uuid: string }> };

export const GET = withErrorHandler<{ uuid: string }>(async (request: NextRequest, context: RouteContext) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const denied = checkAgentPermission(auth, "project:read");
  if (denied) return denied;
  const { uuid: projectUuid } = await context.params;
  return success({ assignments: await listAssignedAgentTeams(auth, projectUuid) });
});

export const POST = withErrorHandler<{ uuid: string }>(async (request: NextRequest, context: RouteContext) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const { uuid: projectUuid } = await context.params;
  const body = await parseBody(request);
  return success({ assignment: await assignAgentTeam(auth, projectUuid, body) });
});
