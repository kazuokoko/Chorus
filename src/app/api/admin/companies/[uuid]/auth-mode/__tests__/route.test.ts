import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  db: {
    $transaction: vi.fn(),
    company: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    user: {
      delete: vi.fn(),
      deleteMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    userCredentialToken: {
      deleteMany: vi.fn(),
    },
    localUserAudit: {
      create: vi.fn(),
    },
  },
  superAdmin: vi.fn(),
  publishAccess: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.db }));
vi.mock("@/lib/super-admin", () => ({ getSuperAdminFromRequest: mocks.superAdmin }));
vi.mock("@/lib/account-access-events", () => ({
  publishAccountAccessChanged: mocks.publishAccess,
}));

import { GET, PATCH } from "@/app/api/admin/companies/[uuid]/auth-mode/route";
import { getCompanyAuthMode, updateCompanyAuthMode } from "@/services/company.service";
import type { SuperAdminAuthContext } from "@/types/auth";

const companyUuid = "00000000-0000-4000-8000-000000000010";
const updatedAt = new Date("2026-12-21T04:00:00.000Z");
const superAdmin: SuperAdminAuthContext = { type: "super_admin", email: "root@example.com" };
const routeContext = { params: Promise.resolve({ uuid: companyUuid }) };

interface StoredCompany {
  uuid: string;
  name: string;
  localAuthEnabled: boolean;
  oidcEnabled: boolean;
  oidcIssuer: string | null;
  oidcClientId: string | null;
  emailDomains: string[];
  updatedAt: Date;
}

let company: StoredCompany;
let tx: {
  $queryRaw: ReturnType<typeof vi.fn>;
  company: {
    findUnique: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  user: typeof mocks.db.user;
  userCredentialToken: typeof mocks.db.userCredentialToken;
  localUserAudit: {
    create: ReturnType<typeof vi.fn>;
  };
};

function makeRequest(method: "GET" | "PATCH", body?: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost/api/admin/companies/${companyUuid}/auth-mode`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  company = {
    uuid: companyUuid,
    name: "Acme Workspace",
    localAuthEnabled: false,
    oidcEnabled: true,
    oidcIssuer: "https://idp.acme.example",
    oidcClientId: "acme-client",
    emailDomains: ["acme.example"],
    updatedAt,
  };

  tx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    company: {
      findUnique: vi.fn().mockImplementation(async ({ where }: { where: { uuid: string } }) =>
        where.uuid === company.uuid ? { ...company } : null,
      ),
      update: vi.fn().mockImplementation(async ({ data }: { data: Partial<StoredCompany> }) => {
        company = { ...company, ...data, updatedAt: new Date("2026-12-21T04:05:00.000Z") };
        return { ...company };
      }),
    },
    user: mocks.db.user,
    userCredentialToken: mocks.db.userCredentialToken,
    localUserAudit: {
      create: vi.fn().mockResolvedValue({ uuid: "audit-1" }),
    },
  };

  mocks.db.company.findUnique.mockImplementation(async ({ where }: { where: { uuid: string } }) =>
    where.uuid === company.uuid ? { ...company } : null,
  );
  mocks.db.$transaction.mockImplementation(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx));
  mocks.superAdmin.mockResolvedValue(superAdmin);
});

describe("GET/PATCH /api/admin/companies/[uuid]/auth-mode authorization", () => {
  it.each([
    ["unauthenticated", {}],
    ["ordinary user session cookie", { cookie: "user_session=some-user-jwt" }],
    ["workspace admin bearer token", { authorization: "Bearer some-workspace-admin-jwt" }],
    ["agent API key with admin privileges", { authorization: "Bearer cho_admin_key_123" }],
  ])("rejects %s with 401 before touching the database", async (_label, headers) => {
    mocks.superAdmin.mockResolvedValue(null);
    const getRes = await GET(makeRequest("GET", undefined, headers), routeContext);
    const patchRes = await PATCH(makeRequest("PATCH", { localAuthEnabled: true }, headers), routeContext);
    expect(getRes.status).toBe(401);
    expect(patchRes.status).toBe(401);
    expect(mocks.db.company.findUnique).not.toHaveBeenCalled();
    expect(mocks.db.$transaction).not.toHaveBeenCalled();
  });

  it("enforces SuperAdminAuthContext directly in the service layer", async () => {
    const nonSuperAdmin = { type: "user", email: "admin@acme.example" } as unknown as SuperAdminAuthContext;
    await expect(getCompanyAuthMode(nonSuperAdmin, companyUuid)).rejects.toMatchObject({ status: 403 });
    await expect(updateCompanyAuthMode(nonSuperAdmin, companyUuid, { localAuthEnabled: true })).rejects.toMatchObject({ status: 403 });
    expect(mocks.db.$transaction).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/companies/[uuid]/auth-mode", () => {
  it.each([
    [{ localAuthEnabled: false, oidcEnabled: true }, "oidc_only"],
    [{ localAuthEnabled: true, oidcEnabled: false }, "local_only"],
    [{ localAuthEnabled: true, oidcEnabled: true }, "mixed"],
    [{ localAuthEnabled: false, oidcEnabled: false }, "none"],
  ] as const)("reads %j as authMode=%s with Cache-Control: no-store", async (flags, expectedMode) => {
    Object.assign(company, flags);
    const res = await GET(makeRequest("GET"), routeContext);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const json = await res.json();
    expect(json).toEqual({
      success: true,
      data: {
        companyUuid,
        companyName: "Acme Workspace",
        authMode: expectedMode,
        localAuthEnabled: flags.localAuthEnabled,
        oidcEnabled: flags.oidcEnabled,
        oidcIssuer: "https://idp.acme.example",
        oidcClientId: "acme-client",
        emailDomains: ["acme.example"],
        updatedAt: updatedAt.toISOString(),
      },
    });
  });

  it("returns 404 when the target company does not exist", async () => {
    const res = await GET(makeRequest("GET"), { params: Promise.resolve({ uuid: "00000000-0000-4000-8000-000000000099" }) });
    expect(res.status).toBe(404);
  });
});

describe("PATCH /api/admin/companies/[uuid]/auth-mode", () => {
  it("enables localAuthEnabled alongside OIDC to form mixed mode, locking the company and auditing", async () => {
    const res = await PATCH(makeRequest("PATCH", { localAuthEnabled: true }), routeContext);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.data).toMatchObject({
      companyUuid,
      authMode: "mixed",
      localAuthEnabled: true,
      oidcEnabled: true,
      oidcIssuer: "https://idp.acme.example",
      oidcClientId: "acme-client",
    });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.company.findUnique.mock.invocationCallOrder[0]);
    expect(tx.localUserAudit.create).toHaveBeenCalledWith({
      data: {
        companyUuid,
        actorType: "super_admin",
        actorUuid: superAdmin.email,
        targetUuid: companyUuid,
        action: "company_auth_mode_updated",
      },
    });
    expect(mocks.publishAccess).toHaveBeenCalledExactlyOnceWith({ companyUuid });
  });

  it("enables OIDC with issuer/clientId/domains on a local-only company to form mixed mode", async () => {
    company = {
      ...company,
      localAuthEnabled: true,
      oidcEnabled: false,
      oidcIssuer: null,
      oidcClientId: null,
      emailDomains: [],
    };
    const res = await PATCH(
      makeRequest("PATCH", {
        oidcEnabled: true,
        oidcIssuer: "https://sso.acme.example",
        oidcClientId: "new-client-id",
        emailDomains: ["ACME.EXAMPLE", "acme.example", "corp.example"],
      }),
      routeContext,
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toMatchObject({
      authMode: "mixed",
      localAuthEnabled: true,
      oidcEnabled: true,
      oidcIssuer: "https://sso.acme.example",
      oidcClientId: "new-client-id",
      emailDomains: ["acme.example", "corp.example"],
    });
  });

  it("disabling localAuthEnabled or oidcEnabled never deletes users, credentials, or tokens", async () => {
    company = { ...company, localAuthEnabled: true, oidcEnabled: true };

    const disableLocal = await PATCH(makeRequest("PATCH", { localAuthEnabled: false }), routeContext);
    expect(disableLocal.status).toBe(200);
    expect((await disableLocal.json()).data).toMatchObject({
      authMode: "oidc_only",
      localAuthEnabled: false,
      oidcEnabled: true,
    });

    const disableOidc = await PATCH(makeRequest("PATCH", { oidcEnabled: false }), routeContext);
    expect(disableOidc.status).toBe(200);
    expect((await disableOidc.json()).data).toMatchObject({
      authMode: "none",
      localAuthEnabled: false,
      oidcEnabled: false,
      oidcIssuer: "https://idp.acme.example",
      oidcClientId: "acme-client",
    });

    // Disabling modes must never delete or mutate user identities or credential tokens.
    expect(mocks.db.user.delete).not.toHaveBeenCalled();
    expect(mocks.db.user.deleteMany).not.toHaveBeenCalled();
    expect(mocks.db.user.update).not.toHaveBeenCalled();
    expect(mocks.db.user.updateMany).not.toHaveBeenCalled();
    expect(mocks.db.userCredentialToken.deleteMany).not.toHaveBeenCalled();
    expect(mocks.publishAccess).toHaveBeenCalledTimes(2);
  });

  it("rejects enabling OIDC without both issuer and clientId", async () => {
    company = { ...company, localAuthEnabled: true, oidcEnabled: false, oidcIssuer: null, oidcClientId: null };
    const missingBoth = await PATCH(makeRequest("PATCH", { oidcEnabled: true }), routeContext);
    expect(missingBoth.status).toBe(400);

    const missingClient = await PATCH(
      makeRequest("PATCH", { oidcEnabled: true, oidcIssuer: "https://idp.acme.example" }),
      routeContext,
    );
    expect(missingClient.status).toBe(400);
    expect(tx.company.update).not.toHaveBeenCalled();
    expect(mocks.publishAccess).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { unknownField: true },
    { localAuthEnabled: "true" },
    { oidcIssuer: "ftp://idp.acme.example" },
    { oidcIssuer: "https://user:secret@idp.acme.example" },
    { oidcIssuer: "not-a-url" },
    { emailDomains: ["bad@domain.com"] },
    { emailDomains: ["   "] },
  ])("rejects malformed auth-mode payload %j before updating company", async payload => {
    const res = await PATCH(makeRequest("PATCH", payload), routeContext);
    expect(res.status).toBe(400);
    expect(tx.company.update).not.toHaveBeenCalled();
    expect(mocks.publishAccess).not.toHaveBeenCalled();
  });

  it("returns 404 when updating a nonexistent company", async () => {
    const res = await PATCH(
      makeRequest("PATCH", { localAuthEnabled: true }),
      { params: Promise.resolve({ uuid: "00000000-0000-4000-8000-000000000099" }) },
    );
    expect(res.status).toBe(404);
    expect(mocks.publishAccess).not.toHaveBeenCalled();
  });

  it("does not publish access change when transaction rolls back", async () => {
    tx.localUserAudit.create.mockRejectedValueOnce(new Error("DB write failed"));
    const res = await PATCH(makeRequest("PATCH", { localAuthEnabled: true }), routeContext);
    expect(res.status).toBe(500);
    expect(mocks.publishAccess).not.toHaveBeenCalled();
  });
});
