import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { decodeJwt, SignJWT } from "jose";

const { bus, db, mockCookies } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { EventEmitter } = require("node:events") as typeof import("node:events");
  const bus = new EventEmitter();
  bus.setMaxListeners(0);
  return {
    bus,
    db: {
      company: { findFirst: vi.fn() },
      user: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
      userCredentialToken: { deleteMany: vi.fn() },
      apiKey: { findUnique: vi.fn(), update: vi.fn() },
    },
    mockCookies: vi.fn(),
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/event-bus", () => ({ eventBus: bus }));
vi.mock("next/headers", () => ({ cookies: mockCookies }));

import { POST as localLogin } from "@/app/api/auth/local/login/route";
import { GET as sessionProbe } from "@/app/api/session/route";
import { getAuthContext, getPasswordChangeAuthContext, requireAuth, requireUser } from "@/lib/auth";
import { getServerAuthContext } from "@/lib/auth-server";
import {
  createUserAccessToken,
  resolveUserSession,
  verifyAccessToken,
  PASSWORD_CHANGE_TOKEN_MAX_AGE,
  ACCESS_TOKEN_MAX_AGE,
} from "@/lib/user-session";
import { validateApiKey } from "@/lib/api-key";
import { validateStreamCredential } from "@/lib/stream-credentials";
import { createSseAuthGate } from "@/lib/sse-auth";
import { resetAuthThrottleForTests } from "@/lib/auth-throttle";
import {
  completeLocalPasswordChange,
  forceLocalPasswordRotation,
  type CredentialTx,
} from "@/services/credential-primitives";
import { makeLocalUser, password } from "@/services/__tests__/local-user.fixture";

const companyUuid = "00000000-0000-4000-8000-000000000051";
const userUuid = "00000000-0000-4000-8000-000000000052";
const initialHash = await bcrypt.hash(password, 12);
const ctx = { params: Promise.resolve({}) };

type StoredUser = ReturnType<typeof makeLocalUser> & {
  company: {
    uuid: string;
    name: string;
    localAuthEnabled: boolean;
    oidcEnabled: boolean;
    oidcIssuer: string | null;
    oidcClientId: string | null;
  };
};

let user: StoredUser;
let tx: CredentialTx;

function loginRequest(body: unknown) {
  return new NextRequest("http://localhost/api/auth/local/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  bus.removeAllListeners();
  resetAuthThrottleForTests();
  vi.stubEnv("NEXTAUTH_SECRET", "mixed-auth-and-forced-rotation-secret");
  vi.stubEnv("AUTH_TRUST_PROXY", "false");
  vi.stubEnv("COOKIE_SECURE", "true");

  // Mixed user in a mixed company: both trusted OIDC identity and Chorus-local credential.
  user = {
    ...makeLocalUser({
      uuid: userUuid,
      companyUuid,
      authType: "oidc",
      oidcSub: "idp-real-subject-1",
      localCredentialEnabled: true,
      passwordHash: initialHash,
      passwordChangeRequiredAt: null,
      workspaceAdmin: true,
      sessionVersion: 5,
    }),
    company: {
      uuid: companyUuid,
      name: "Mixed Co",
      localAuthEnabled: true,
      oidcEnabled: true,
      oidcIssuer: "https://idp.mixed.example",
      oidcClientId: "client-mixed",
    },
  };

  db.company.findFirst.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
    if (where.uuid && where.uuid !== user.company.uuid) return null;
    if (where.oidcEnabled && !user.company.oidcEnabled) return null;
    if (where.oidcIssuer && where.oidcIssuer !== user.company.oidcIssuer) return null;
    return { ...user.company };
  });

  db.user.findFirst.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
    if (where.companyUuid && where.companyUuid !== user.companyUuid) return null;
    if (where.uuid && where.uuid !== user.uuid) return null;
    if (where.username && where.username !== user.username) return null;
    if (where.localEmail && where.localEmail !== user.localEmail) return null;
    if (where.company) {
      const companyWhere = where.company as { localAuthEnabled?: boolean; oidcEnabled?: boolean };
      if (companyWhere.localAuthEnabled !== undefined && user.company.localAuthEnabled !== companyWhere.localAuthEnabled) return null;
      if (companyWhere.oidcEnabled !== undefined && user.company.oidcEnabled !== companyWhere.oidcEnabled) return null;
    }
    if (where.OR && Array.isArray(where.OR)) {
      const matched = where.OR.some((branch: Record<string, unknown>) =>
        (branch.authType !== undefined && user.authType === branch.authType) ||
        (branch.localCredentialEnabled !== undefined && user.localCredentialEnabled === branch.localCredentialEnabled),
      );
      if (!matched) return null;
    }
    return { ...user, company: { ...user.company } };
  });

  db.user.findUnique.mockImplementation(async ({ where }: { where: { uuid: string } }) =>
    where.uuid === user.uuid ? { ...user, company: { ...user.company } } : null,
  );

  db.user.update.mockImplementation(async ({ where, data }: { where: { uuid: string }; data: Record<string, unknown> }) => {
    if (where.uuid !== user.uuid) throw new Error("User not found");
    for (const [key, value] of Object.entries(data)) {
      if (value === undefined) continue;
      if (key === "sessionVersion" && typeof value === "object" && value !== null && "increment" in value) {
        user.sessionVersion += (value as { increment: number }).increment;
      } else {
        Object.assign(user, { [key]: value });
      }
    }
    return { ...user };
  });

  db.userCredentialToken.deleteMany.mockResolvedValue({ count: 1 });

  db.apiKey.findUnique.mockResolvedValue({
    uuid: "key-mixed",
    revokedAt: null,
    expiresAt: null,
    agent: {
      uuid: "agent-mixed",
      name: "Mixed Agent",
      companyUuid,
      ownerUuid: userUuid,
      roles: ["developer_agent"],
      permissions: [],
    },
  });
  db.apiKey.update.mockResolvedValue({});

  tx = db as unknown as CredentialTx;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("mixed local/OIDC coexistence and independent mode disabling", () => {
  it("allows local login and full session resolution for a mixed user (authType=oidc, localCredentialEnabled=true) in a mixed company", async () => {
    const res = await localLogin(loginRequest({ companyUuid, identifier: "alice", password }), ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const json = await res.json();
    expect(json.data).toMatchObject({
      passwordChangeRequired: false,
      user: { uuid: userUuid, companyUuid, workspaceAdmin: true },
    });

    const cookie = res.cookies.get("user_session")!;
    expect(cookie.maxAge).toBe(ACCESS_TOKEN_MAX_AGE);
    expect(decodeJwt(cookie.value)).toMatchObject({
      authType: "local",
      sessionVersion: 5,
      sessionScope: "full",
    });

    const cookieReq = new NextRequest("http://localhost/api/projects", {
      headers: { cookie: `user_session=${cookie.value}` },
    });
    const auth = await getAuthContext(cookieReq);
    expect(auth).toMatchObject({
      type: "user",
      actorUuid: userUuid,
      companyUuid,
      authType: "local",
      workspaceAdmin: true,
      localAuthEnabled: true,
    });

    // Owned Agent API key also works in mixed mode (both for mixed and pure-local owners).
    expect((await validateApiKey("cho_mixed")).valid).toBe(true);
    user.authType = "local";
    user.oidcSub = `local_${userUuid}`;
    expect((await validateApiKey("cho_mixed")).valid).toBe(true);
  });

  it("blocks local login, local sessions, and local SSE streams when localAuthEnabled is disabled, while OIDC and mixed-owner keys keep working", async () => {
    const res = await localLogin(loginRequest({ companyUuid, identifier: "alice", password }), ctx);
    const localToken = res.cookies.get("user_session")!.value;

    // Disable local auth independently while keeping OIDC enabled.
    user.company.localAuthEnabled = false;

    expect((await localLogin(loginRequest({ companyUuid, identifier: "alice", password }), ctx)).status).toBe(401);
    expect(
      await getAuthContext(new NextRequest("http://localhost/api/projects", { headers: { cookie: `user_session=${localToken}` } })),
    ).toBeNull();
    expect(
      await validateStreamCredential(
        { type: "user", companyUuid, actorUuid: userUuid },
        { kind: "session", authType: "local", sessionVersion: user.sessionVersion, sessionScope: "full" },
      ),
    ).toBe(false);

    // OIDC stream and mixed-owner API key remain valid because OIDC is still enabled.
    expect(
      await validateStreamCredential(
        { type: "user", companyUuid, actorUuid: userUuid },
        { kind: "oidc", issuer: "https://idp.mixed.example" },
      ),
    ).toBe(true);
    expect((await validateApiKey("cho_mixed")).valid).toBe(true);

    // Pure-local owner's key is blocked when localAuthEnabled is disabled.
    user.authType = "local";
    user.oidcSub = `local_${userUuid}`;
    expect((await validateApiKey("cho_mixed")).valid).toBe(false);
  });

  it("blocks OIDC streams and OIDC JWT sessions when oidcEnabled is disabled, while local auth remains active", async () => {
    user.company.oidcEnabled = false;

    expect(
      await validateStreamCredential(
        { type: "user", companyUuid, actorUuid: userUuid },
        { kind: "oidc", issuer: "https://idp.mixed.example" },
      ),
    ).toBe(false);
    expect(
      await resolveUserSession({
        type: "user",
        userUuid,
        companyUuid,
        email: user.email!,
        oidcSub: user.oidcSub,
        authType: "oidc",
        sessionVersion: user.sessionVersion,
      }),
    ).toBeNull();

    // Local login and local sessions continue working unaffected.
    const res = await localLogin(loginRequest({ companyUuid, identifier: "alice", password }), ctx);
    expect(res.status).toBe(200);
    const localToken = res.cookies.get("user_session")!.value;
    expect(
      await getAuthContext(new NextRequest("http://localhost/api/projects", { headers: { cookie: `user_session=${localToken}` } })),
    ).toMatchObject({ actorUuid: userUuid, authType: "local" });
  });

  it("validates sessionVersion on versioned OIDC JWT sessions and rejects local sessions when localCredentialEnabled is revoked", async () => {
    const validOidcSession = await resolveUserSession({
      type: "user",
      userUuid,
      companyUuid,
      email: user.email!,
      oidcSub: user.oidcSub,
      authType: "oidc",
      sessionVersion: 5,
    });
    expect(validOidcSession).toMatchObject({ actorUuid: userUuid, authType: "oidc", workspaceAdmin: false });

    const staleOidcSession = await resolveUserSession({
      type: "user",
      userUuid,
      companyUuid,
      email: user.email!,
      oidcSub: user.oidcSub,
      authType: "oidc",
      sessionVersion: 4,
    });
    expect(staleOidcSession).toBeNull();

    // Revoking localCredentialEnabled on a mixed user immediately invalidates local sessions.
    user.localCredentialEnabled = false;
    expect(
      await resolveUserSession({
        type: "user",
        userUuid,
        companyUuid,
        email: user.email!,
        oidcSub: user.oidcSub,
        authType: "local",
        sessionVersion: 5,
      }),
    ).toBeNull();
  });

  it("falls through from an invalid OIDC cookie to a valid local user_session in getServerAuthContext", async () => {
    const localToken = await createUserAccessToken({
      type: "user",
      userUuid,
      companyUuid,
      email: user.email!,
      oidcSub: `local_${userUuid}`,
      authType: "local",
      sessionVersion: user.sessionVersion,
      sessionScope: "full",
    });
    mockCookies.mockResolvedValue({
      get: (name: string) => {
        if (name === "oidc_access_token") return { name, value: "not-a-valid-oidc-jwt" };
        if (name === "user_session") return { name, value: localToken };
        return undefined;
      },
    });
    const serverAuth = await getServerAuthContext();
    expect(serverAuth).toMatchObject({ actorUuid: userUuid, authType: "local" });
  });

  it("closes active SSE streams immediately on company-wide auth-mode invalidation broadcast", async () => {
    const auth = { type: "user" as const, companyUuid, actorUuid: userUuid, authType: "local" as const };
    const controller = { enqueue: vi.fn(), close: vi.fn() };
    const cleanup = vi.fn();
    const request = new NextRequest("http://localhost/api/events");
    const localToken = await createUserAccessToken({
      type: "user",
      userUuid,
      companyUuid,
      email: user.email!,
      oidcSub: `local_${userUuid}`,
      authType: "local",
      sessionVersion: user.sessionVersion,
      sessionScope: "full",
    });
    request.cookies.set("user_session", localToken);

    const gate = createSseAuthGate(
      request,
      auth,
      controller as unknown as ReadableStreamDefaultController<Uint8Array>,
      cleanup,
    );
    await gate.send("before-disable");
    expect(controller.enqueue).toHaveBeenCalledTimes(1);

    // Superadmin disables localAuthEnabled and publishes a company-wide access change.
    user.company.localAuthEnabled = false;
    bus.emit("account_access_changed", { companyUuid });
    await gate.send("must-not-deliver");
    expect(gate.closed).toBe(true);
    expect(controller.enqueue).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});

describe("server-enforced forced password rotation lifecycle", () => {
  it("invalidates normal sessions, restricts login to password_change scope, blocks ordinary APIs, and restores full access only after password change completes", async () => {
    // 1. User has a normal full session before forced rotation.
    const initialLogin = await localLogin(loginRequest({ companyUuid, identifier: "alice", password }), ctx);
    expect(initialLogin.status).toBe(200);
    const oldNormalToken = initialLogin.cookies.get("user_session")!.value;
    expect(
      await getAuthContext(new NextRequest("http://localhost/api/projects", { headers: { cookie: `user_session=${oldNormalToken}` } })),
    ).toMatchObject({ actorUuid: userUuid, authType: "local", workspaceAdmin: true });

    // 2. Superadmin triggers forced rotation.
    await forceLocalPasswordRotation(tx, user);
    expect(user.passwordChangeRequiredAt).toBeInstanceOf(Date);
    expect(user.sessionVersion).toBe(6);
    expect(db.userCredentialToken.deleteMany).toHaveBeenCalledWith({
      where: { companyUuid, userUuid },
    });

    // 3. Previously issued normal session is immediately rejected everywhere.
    expect(
      await getAuthContext(new NextRequest("http://localhost/api/projects", { headers: { cookie: `user_session=${oldNormalToken}` } })),
    ).toBeNull();
    expect(
      await getPasswordChangeAuthContext(
        new NextRequest("http://localhost/api/users/me/password", { headers: { cookie: `user_session=${oldNormalToken}` } }),
      ),
    ).toBeNull();

    // Even a normal-scope token carrying the NEW sessionVersion is rejected while passwordChangeRequiredAt is set.
    const forgedNormalWithNewVersion = await createUserAccessToken({
      type: "user",
      userUuid,
      companyUuid,
      email: user.email!,
      oidcSub: `local_${userUuid}`,
      authType: "local",
      sessionVersion: 6,
      sessionScope: "full",
    });
    expect(
      await getAuthContext(
        new NextRequest("http://localhost/api/projects", { headers: { cookie: `user_session=${forgedNormalWithNewVersion}` } }),
      ),
    ).toBeNull();

    // 4. Next local login with current password issues ONLY a restricted password_change session.
    const forcedLogin = await localLogin(loginRequest({ companyUuid, identifier: "alice", password }), ctx);
    expect(forcedLogin.status).toBe(200);
    expect(forcedLogin.headers.get("cache-control")).toBe("no-store");
    const forcedBody = await forcedLogin.json();
    expect(forcedBody.data).toEqual({
      user: {
        uuid: userUuid,
        companyUuid,
        email: "alice@example.com",
        name: "Alice",
        workspaceAdmin: false,
      },
      passwordChangeRequired: true,
    });

    const restrictedCookie = forcedLogin.cookies.get("user_session")!;
    expect(restrictedCookie.maxAge).toBe(PASSWORD_CHANGE_TOKEN_MAX_AGE);
    expect(decodeJwt(restrictedCookie.value)).toMatchObject({
      authType: "local",
      sessionVersion: 6,
      sessionScope: "password_change",
    });

    // 5. Ordinary application APIs, session probe, Server Components, and SSE streams all reject the restricted token.
    const restrictedCookieReq = new NextRequest("http://localhost/api/projects", {
      headers: { cookie: `user_session=${restrictedCookie.value}` },
    });
    const restrictedBearerReq = new NextRequest("http://localhost/api/projects", {
      headers: { authorization: `Bearer ${restrictedCookie.value}` },
    });

    expect(await getAuthContext(restrictedCookieReq)).toBeNull();
    expect(await getAuthContext(restrictedBearerReq)).toBeNull();

    const guardedHandler = vi.fn().mockResolvedValue(NextResponse.json({ success: true }));
    expect((await requireAuth(guardedHandler)(restrictedCookieReq, ctx)).status).toBe(401);
    expect((await requireUser(guardedHandler)(restrictedBearerReq, ctx)).status).toBe(401);
    expect(guardedHandler).not.toHaveBeenCalled();

    // /api/session probe must reject restricted sessions so dashboard/login redirect guards cannot bypass forced rotation.
    expect((await sessionProbe(restrictedCookieReq)).status).toBe(401);

    mockCookies.mockResolvedValue({
      get: (name: string) => (name === "user_session" ? { name, value: restrictedCookie.value } : undefined),
    });
    expect(await getServerAuthContext()).toBeNull();

    expect(
      await validateStreamCredential(
        { type: "user", companyUuid, actorUuid: userUuid },
        { kind: "session", authType: "local", sessionVersion: 6, sessionScope: "password_change" },
      ),
    ).toBe(false);

    // 6. Dedicated password-change/bootstrap auth helper DOES accept the restricted session (with workspaceAdmin=false).
    const restrictedAuth = await getPasswordChangeAuthContext(restrictedCookieReq);
    expect(restrictedAuth).toMatchObject({
      type: "user",
      companyUuid,
      actorUuid: userUuid,
      authType: "local",
      workspaceAdmin: false,
      sessionScope: "password_change",
      passwordChangeRequired: true,
    });

    // 7. Completing password change applies bcrypt policy, clears passwordChangeRequiredAt, and increments sessionVersion.
    const newPassword = "new-secure-password-456";
    await completeLocalPasswordChange(tx, user, newPassword);
    expect(user.passwordChangeRequiredAt).toBeNull();
    expect(user.sessionVersion).toBe(7);
    expect(bcrypt.getRounds(user.passwordHash!)).toBe(12);
    expect(await bcrypt.compare(newPassword, user.passwordHash!)).toBe(true);

    // Old restricted token is now rejected even on password-change endpoints.
    expect(await getPasswordChangeAuthContext(restrictedCookieReq)).toBeNull();

    // Old password no longer logs in; new password establishes a fresh full session.
    expect((await localLogin(loginRequest({ companyUuid, identifier: "alice", password }), ctx)).status).toBe(401);
    const freshLogin = await localLogin(loginRequest({ companyUuid, identifier: "alice", password: newPassword }), ctx);
    expect(freshLogin.status).toBe(200);
    expect((await freshLogin.json()).data).toMatchObject({
      passwordChangeRequired: false,
      user: { uuid: userUuid, workspaceAdmin: true },
    });
    const freshToken = freshLogin.cookies.get("user_session")!.value;
    expect(
      await getAuthContext(new NextRequest("http://localhost/api/projects", { headers: { cookie: `user_session=${freshToken}` } })),
    ).toMatchObject({ actorUuid: userUuid, authType: "local", workspaceAdmin: true });
  });

  it("rejects unknown/tampered sessionScope claims and non-local password_change tokens", async () => {
    const secret = new TextEncoder().encode("mixed-auth-and-forced-rotation-secret");
    const tampered = await new SignJWT({
      type: "user",
      tokenType: "access",
      userUuid,
      companyUuid,
      email: user.email,
      oidcSub: user.oidcSub,
      authType: "local",
      sessionVersion: user.sessionVersion,
      sessionScope: "admin_override",
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(secret);

    expect(await verifyAccessToken(tampered)).toBeNull();

    user.passwordChangeRequiredAt = new Date();
    expect(
      await resolveUserSession(
        {
          type: "user",
          userUuid,
          companyUuid,
          email: user.email!,
          oidcSub: user.oidcSub,
          authType: "oidc",
          sessionVersion: user.sessionVersion,
          sessionScope: "password_change",
        },
        { allowRestrictedPasswordChange: true },
      ),
    ).toBeNull();
  });

  it("rejects forced rotation for users without a local password", async () => {
    user.localCredentialEnabled = false;
    user.passwordHash = null;
    await expect(forceLocalPasswordRotation(tx, user)).rejects.toMatchObject({ status: 400 });
  });
});
