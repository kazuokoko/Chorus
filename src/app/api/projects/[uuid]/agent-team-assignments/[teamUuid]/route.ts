import type { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { unassignAgentTeam } from "@/services/project-assigned-agent-team.service";

type RouteContext = { params: Promise<{ uuid: string; teamUuid: string }> };

export const DELETE = withErrorHandler<{ uuid: string; teamUuid: string }>(async (request: NextRequest, context: RouteContext) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const { uuid: projectUuid, teamUuid } = await context.params;
  return success(await unassignAgentTeam(auth, projectUuid, teamUuid));
});
