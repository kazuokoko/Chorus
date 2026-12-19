// src/app/api/agent-connections/workgroups/route.ts
// Agent workgroups aggregate — the Settings agent-team membership map the
// grouped presence roster needs, in ONE bounded round-trip (no per-agent N+1).
//
//   GET /api/agent-connections/workgroups
//   → { success: true, data: { workgroups: { [agentUuid]: [{ teamUuid, teamName }] } } }
//
// Visibility is enforced by the service's query scope (identical to
// /api/agent-connections): a user sees the workgroups of the agents they own, an
// agent key sees only its own. Auth is required (401 without it); no new
// permission bit, no MCP tool — this is the same "owner-scoped read" precedent as
// the connection list it completes.

import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { listAgentWorkgroups } from "@/services/agent-workgroup.service";

// GET /api/agent-connections/workgroups - agentUuid -> workgroups[]
export const GET = withErrorHandler(async (request: NextRequest) => {
  const auth = await getAuthContext(request);
  if (!auth) {
    return errors.unauthorized();
  }

  const workgroups = await listAgentWorkgroups({
    type: auth.type,
    companyUuid: auth.companyUuid,
    actorUuid: auth.actorUuid,
    ownerUuid: auth.ownerUuid,
  });

  return success({ workgroups });
});
