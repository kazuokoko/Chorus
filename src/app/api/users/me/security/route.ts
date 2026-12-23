// src/app/api/users/me/security/route.ts
// Minimal, secret-free security posture for the signed-in user: auth mode,
// workspace auth toggles, pending forced rotation and session scope. Read-only,
// so no Origin check; restricted password_change sessions may resolve here
// because they are the bootstrap path for the self-change flow.

import { NextRequest } from "next/server";
import { getPasswordChangeAuthContext } from "@/lib/auth";
import { withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getOwnSecurityState } from "@/services/admin-account.service";

// GET /api/users/me/security
export const GET = withErrorHandler(async (request: NextRequest) => {
  const auth = await getPasswordChangeAuthContext(request);
  if (!auth || auth.type !== "user") return errors.unauthorized();

  const response = success(await getOwnSecurityState(auth));
  response.headers.set("Cache-Control", "no-store");
  return response;
});