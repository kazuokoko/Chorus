// src/lib/user-session.ts
// Default-auth (`user_session`) JWT session management. UUID-based.
//
// The session is a single self-signed JWT cookie. There is NO refresh-token arm:
// the default-login route mints a long-lived token directly (local dev gets 365d),
// and expiry simply routes through the client probe's normal re-login path. (A
// user_refresh cookie + refresh plumbing existed here historically but had no
// producer anywhere — the whole arm was verified unreachable and deleted in the
// auth slim-down, idea 3bf0819c.)

import { SignJWT, jwtVerify } from "jose";
import { NextRequest, NextResponse } from "next/server";
import type { UserAuthContext, UserSessionScope } from "@/types/auth";
import { getCookieOptions } from "@/lib/cookie-utils";
import { getUserAccountState } from "@/services/local-user.service";
import { hasLocalCredential, hasTrustedOidcIdentity } from "@/services/credential-primitives";
import { rememberStreamCredential, streamCredential } from "@/lib/stream-credentials";

const COOKIE_NAME = "user_session";
export const ACCESS_TOKEN_EXPIRY = "1h"; // Access token expiry
export const ACCESS_TOKEN_MAX_AGE = 60 * 60; // Cookie maxAge in seconds — must match ACCESS_TOKEN_EXPIRY
// Restricted forced-rotation session lifetime (short-lived, password-change only).
export const PASSWORD_CHANGE_TOKEN_EXPIRY = "15m";
export const PASSWORD_CHANGE_TOKEN_MAX_AGE = 15 * 60;
// Legacy cookie name — only cleared on logout (its producer was deleted).
const REFRESH_COOKIE_NAME = "user_refresh";

export interface ResolveSessionOptions {
  /**
   * When true, permits a restricted `password_change` session to resolve for
   * the minimal password-change and security-bootstrap endpoints only.
   * Defaults to false so ordinary application APIs fail closed.
   */
  allowRestrictedPasswordChange?: boolean;
}

// Get JWT signing secret
function getSecret(): Uint8Array {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) {
    throw new Error("NEXTAUTH_SECRET is not set");
  }
  return new TextEncoder().encode(secret);
}

// User session payload stored in JWT (UUID-based)
export interface UserSessionPayload {
  type: "user";
  userUuid: string;
  companyUuid: string;
  email: string;
  name?: string;
  oidcSub: string;
  authType?: "local" | "oidc";
  sessionVersion?: number;
  sessionScope?: UserSessionScope;
  // OIDC tokens for external API calls
  oidcAccessToken?: string;
  oidcRefreshToken?: string;
  oidcExpiresAt?: number;
}

function isValidSessionScope(value: unknown): value is UserSessionScope {
  return value === "full" || value === "password_change";
}

// Create user access token (short-lived by default, overridable for local dev)
export async function createUserAccessToken(
  payload: UserSessionPayload,
  expiresIn: string = ACCESS_TOKEN_EXPIRY
): Promise<string> {
  return new SignJWT({
    ...payload,
    tokenType: "access",
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(getSecret());
}

// Verify access token
export async function verifyAccessToken(
  token: string
): Promise<UserSessionPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getSecret());
    if (payload.type === "user" && payload.tokenType === "access" && typeof payload.userUuid === "string" && typeof payload.companyUuid === "string") {
      if (payload.sessionScope !== undefined && !isValidSessionScope(payload.sessionScope)) {
        return null;
      }
      const session: UserSessionPayload = {
        type: "user",
        userUuid: payload.userUuid as string,
        companyUuid: payload.companyUuid as string,
        email: payload.email as string,
        name: payload.name as string | undefined,
        oidcSub: payload.oidcSub as string,
        authType: payload.authType as UserSessionPayload["authType"],
        sessionVersion: payload.sessionVersion as number | undefined,
        ...(payload.sessionScope !== undefined ? { sessionScope: payload.sessionScope } : {}),
        oidcAccessToken: payload.oidcAccessToken as string | undefined,
        oidcRefreshToken: payload.oidcRefreshToken as string | undefined,
        oidcExpiresAt: payload.oidcExpiresAt as number | undefined,
      };
      rememberStreamCredential(session, {
        kind: "session",
        authType: session.authType,
        sessionVersion: session.sessionVersion,
        sessionScope: session.sessionScope,
        expiresAt: typeof payload.exp === "number" ? payload.exp * 1000 : undefined,
      });
      return session;
    }
    return null;
  } catch {
    return null;
  }
}

// Resolve both REST and server-component sessions against current tenant state.
// Authorizes according to the credential method embedded in the session payload
// plus current server-side user/company state, rather than inferring from User.authType alone.
export async function resolveUserSession(
  payload: UserSessionPayload,
  options: ResolveSessionOptions = {},
): Promise<UserAuthContext | null> {
  if (payload.sessionScope !== undefined && !isValidSessionScope(payload.sessionScope)) {
    return null;
  }

  const user = await getUserAccountState(payload.companyUuid, payload.userUuid);
  if (!user || user.companyUuid !== payload.companyUuid || user.deletedAt || user.status !== "active") return null;

  const allowRestricted = options.allowRestrictedPasswordChange === true;

  if (payload.authType === "local") {
    const hasLocal = hasLocalCredential({
      authType: user.authType,
      localCredentialEnabled: Boolean(user.localCredentialEnabled),
    });
    if (
      !user.company.localAuthEnabled ||
      !hasLocal ||
      !Number.isInteger(payload.sessionVersion) ||
      payload.sessionVersion !== user.sessionVersion
    ) {
      return null;
    }

    const rotationRequired = Boolean(user.passwordChangeRequiredAt);
    const isRestrictedToken = payload.sessionScope === "password_change";

    if (isRestrictedToken) {
      if (!allowRestricted || !rotationRequired) return null;
    } else if (rotationRequired) {
      // Forced rotation invalidates normal sessions even before/beyond version checks.
      return null;
    }

    const context: UserAuthContext = {
      type: "user",
      companyUuid: user.companyUuid,
      actorUuid: user.uuid,
      email: user.email ?? undefined,
      name: user.name ?? undefined,
      authType: "local",
      workspaceAdmin: !isRestrictedToken && user.workspaceAdmin,
      localAuthEnabled: user.company.localAuthEnabled,
      ...(isRestrictedToken ? { sessionScope: "password_change" as const, passwordChangeRequired: true } : {}),
    };
    rememberStreamCredential(
      context,
      streamCredential(payload) ?? {
        kind: "session",
        authType: payload.authType,
        sessionVersion: payload.sessionVersion,
        sessionScope: payload.sessionScope,
      },
    );
    return context;
  }

  // Non-local sessions may never carry the local-only password_change scope.
  if (payload.sessionScope === "password_change") return null;

  // Validate sessionVersion whenever carried by a non-local session token.
  if (
    payload.sessionVersion !== undefined &&
    (!Number.isInteger(payload.sessionVersion) || payload.sessionVersion !== user.sessionVersion)
  ) {
    return null;
  }

  if (payload.authType === "oidc") {
    if (!user.company.oidcEnabled || !hasTrustedOidcIdentity(user)) return null;
  } else {
    // Legacy / default-auth session (no authType claim): must not resolve a
    // local-only account or route into a local-auth company.
    if (user.authType === "local" || user.company.localAuthEnabled) return null;
  }

  const context: UserAuthContext = {
    type: "user",
    companyUuid: user.companyUuid,
    actorUuid: user.uuid,
    email: user.email ?? undefined,
    name: user.name ?? undefined,
    authType: "oidc",
    workspaceAdmin: false,
    localAuthEnabled: user.company.localAuthEnabled,
  };
  rememberStreamCredential(
    context,
    streamCredential(payload) ?? {
      kind: "session",
      authType: payload.authType,
      sessionVersion: payload.sessionVersion,
      sessionScope: payload.sessionScope,
    },
  );
  return context;
}

// Get user session from request (Bearer token or cookies) - UUID-based
export async function getUserSessionFromRequest(
  request: NextRequest,
  options?: ResolveSessionOptions,
): Promise<UserAuthContext | null> {
  // 1. Try Bearer token from Authorization header first (external integrations;
  //    the browser is cookie-only)
  const authHeader = request.headers.get("authorization");
  const match = authHeader?.match(/^Bearer\s+(.+)$/i);
  const bearerToken = match ? match[1] : null;

  if (bearerToken) {
    const payload = await verifyAccessToken(bearerToken);
    if (payload) {
      return resolveUserSession(payload, options);
    }
  }

  // 2. Fallback to cookie
  const cookieToken = request.cookies.get(COOKIE_NAME)?.value;
  if (!cookieToken) {
    return null;
  }

  const payload = await verifyAccessToken(cookieToken);
  if (!payload) {
    return null;
  }

  return resolveUserSession(payload, options);
}

// Clear user session cookies (also expires the legacy user_refresh cookie)
export function clearUserSessionCookies(response: NextResponse): void {
  response.cookies.set(COOKIE_NAME, "", getCookieOptions(0));

  response.cookies.set(REFRESH_COOKIE_NAME, "", getCookieOptions(0));
}
