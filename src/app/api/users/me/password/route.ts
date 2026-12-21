// src/app/api/users/me/password/route.ts
// Self-service password change for the signed-in user. Accepts normal local
// sessions, restricted `password_change` local sessions (the bootstrap path)
// and OIDC sessions; rejects Agent API keys. Verifies the current password
// before delegating to the shared completion primitive (policy validation,
// forced-state clear, sessionVersion bump, older-session/link revocation).
// Origin-trust checked like other self-service mutation routes.

import { NextRequest } from "next/server";
import { getPasswordChangeAuthContext } from "@/lib/auth";
import { withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { changeOwnPassword } from "@/services/admin-account.service";

function requestOrigin(request: NextRequest): string | null {
  const host = request.headers.get("host");
  if (host === null) return request.nextUrl.origin;
  try {
    const url = new URL(`${request.nextUrl.protocol}//${host}`);
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

// POST /api/users/me/password
export const POST = withErrorHandler(async (request: NextRequest) => {
  const auth = await getPasswordChangeAuthContext(request);
  if (!auth || auth.type !== "user") return errors.unauthorized();

  const configuredOrigin = process.env.NEXTAUTH_URL ? new URL(process.env.NEXTAUTH_URL).origin : null;
  const origin = request.headers.get("origin");
  if (!origin || (origin !== configuredOrigin && origin !== requestOrigin(request))) {
    return errors.forbidden("A trusted Origin is required");
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errors.badRequest("Invalid JSON");
  }

  const result = await changeOwnPassword(auth, body);
  const response = success(result);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
});