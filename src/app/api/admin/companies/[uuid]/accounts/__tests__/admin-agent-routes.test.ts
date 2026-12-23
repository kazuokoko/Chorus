import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

type RecordShape = Record<string, unknown>;

const state = vi.hoisted(() => ({
  companies: new Map<string, RecordShape>(),
  users: [] as RecordShape[],
  agents: [] as RecordShape[],
  apiKeys: [] as RecordShape[],
  agentSeq: 1,
  keySeq: 1,
}));

const mocks = vi.hoisted(() => ({
  db: {} as Record<string, unknown>,
  superAdmin: vi.fn(),
  session: vi.fn(),
  releaseAgentAssignments: vi.fn(),
  releasePublish: vi.fn(),
  publishAccountAccessChanged: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.db }));
vi.mock("@/lib/super-admin", () => ({ getSuperAdminFromRequest: mocks.superAdmin }));
vi.mock("@/lib/user-session", () => ({ getUserSessionFromRequest: mocks.session }));
vi.mock("@/lib/oidc-auth", () => ({ isOidcToken: () => false, verifyOidcAccessToken: vi.fn() }));
vi.mock("@/lib/uuid-resolver", () => ({ isAssignmentOwnedByActor: vi.fn() }));
vi.mock("@/lib/account-access-events", () => ({
  publishAccountAccessChanged: (...args: unknown[]) => mocks.publishAccountAccessChanged(...args),
}));
vi.mock("@/services/agent-assignment-release.service", () => ({
  releaseAgentAssignments: (...args: unknown[]) => mocks.releaseAgentAssignments(...args),
}));

import { GET as listAgents, POST as createAgent } from "@/app/api/admin/companies/[uuid]/accounts/agents/route";
import {
  GET as getAgent,
  PATCH as updateAgent,
  DELETE as deleteAgent,
} from "@/app/api/admin/companies/[uuid]/accounts/agents/[agentUuid]/route";
import {
  GET as listApiKeys,
  POST as createApiKey,
} from "@/app/api/admin/companies/[uuid]/accounts/api-keys/route";
import {
  PATCH as updateApiKey,
  DELETE as revokeApiKey,
} from "@/app/api/admin/companies/[uuid]/accounts/api-keys/[keyUuid]/route";
import { validateApiKey } from "@/lib/api-key";

const root = { type: "super_admin" as const, email: "root@example.com" };
const companyA = "company-a";
const companyB = "company-b";
const ownerA = "owner-a";
const ownerA2 = "owner-a2";
const agentA = "agent-a";
const agentB = "agent-b";
const keyB = "key-b";
const now = new Date("2026-12-21T00:00:00.000Z");

function matchesWhere(record: RecordShape, where: RecordShape = {}) {
  for (const [key, expected] of Object.entries(where)) {
    if (expected === undefined) continue;
    if (key === "deletedAt" && expected === null) {
      if (record.deletedAt !== null) return false;
    } else if (record[key] !== expected) {
      return false;
    }
  }
  return true;
}

function installDb() {
  const db = mocks.db;
  for (const key of Object.keys(db)) delete db[key];

  const company = {
    findUnique: vi.fn(async ({ where }: { where: { uuid: string } }) =>
      state.companies.get(where.uuid) ?? null,
    ),
  };

  const user = {
    findFirst: vi.fn(async ({ where }: { where: RecordShape }) => {
      const found = state.users.find((row) => matchesWhere(row, where));
      if (!found) return null;
      return {
        ...found,
        company: state.companies.get(String(found.companyUuid)),
      };
    }),
  };

  const agentsWithCounts = (rows: RecordShape[]) => rows.map((row) => ({
    ...row,
    _count: { apiKeys: state.apiKeys.filter((key) => key.agentUuid === row.uuid).length },
  }));

  const agent = {
    findMany: vi.fn(async ({ where, skip = 0, take = 100 }: { where: RecordShape; skip?: number; take?: number }) => {
      const rows = state.agents
        .filter((row) => matchesWhere(row, where))
        .sort((a, b) => (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime())
        .slice(skip, skip + take);
      return agentsWithCounts(rows);
    }),
    count: vi.fn(async ({ where }: { where: RecordShape }) =>
      state.agents.filter((row) => matchesWhere(row, where)).length,
    ),
    findFirst: vi.fn(async ({ where, include }: { where: RecordShape; include?: RecordShape }) => {
      const found = state.agents.find((row) => matchesWhere(row, where));
      if (!found) return null;
      const result: RecordShape = { ...found };
      if (include?.apiKeys) {
        result.apiKeys = state.apiKeys
          .filter((key) => key.agentUuid === found.uuid && key.revokedAt === null)
          .map((key) => ({ ...key }));
      }
      return result;
    }),
    create: vi.fn(async ({ data }: { data: RecordShape }) => {
      const row: RecordShape = {
        uuid: `created-agent-${state.agentSeq++}`,
        lastActiveAt: null,
        createdAt: new Date(),
        ...data,
      };
      state.agents.push(row);
      return { ...row };
    }),
    update: vi.fn(async ({ where, data }: { where: { uuid: string }; data: RecordShape }) => {
      const index = state.agents.findIndex((row) => row.uuid === where.uuid);
      if (index < 0) throw new Error("agent not found");
      state.agents[index] = { ...state.agents[index], ...data };
      return { ...state.agents[index] };
    }),
    delete: vi.fn(async ({ where }: { where: { uuid: string } }) => {
      const index = state.agents.findIndex((row) => row.uuid === where.uuid);
      if (index < 0) throw new Error("agent not found");
      const [deleted] = state.agents.splice(index, 1);
      // Mirror the Prisma cascade from Agent -> ApiKey.
      for (let i = state.apiKeys.length - 1; i >= 0; i--) {
        if (state.apiKeys[i].agentUuid === where.uuid) state.apiKeys.splice(i, 1);
      }
      return { ...deleted };
    }),
  };

  const apiKeyWhere = (where: RecordShape = {}) => (key: RecordShape) => {
    if (where.companyUuid && key.companyUuid !== where.companyUuid) return false;
    if (where.revokedAt === null && key.revokedAt !== null) return false;
    if (where.agentUuid && key.agentUuid !== where.agentUuid) return false;
    if (where.uuid && key.uuid !== where.uuid) return false;
    return true;
  };

  const apiKey = {
    findMany: vi.fn(async ({ where, skip = 0, take = 100 }: { where: RecordShape; skip?: number; take?: number }) => {
      return state.apiKeys
        .filter(apiKeyWhere(where))
        .sort((a, b) => (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime())
        .slice(skip, skip + take)
        .map((key) => ({
          ...key,
          agent: state.agents.find((row) => row.uuid === key.agentUuid),
        }));
    }),
    count: vi.fn(async ({ where }: { where: RecordShape }) =>
      state.apiKeys.filter(apiKeyWhere(where)).length,
    ),
    findFirst: vi.fn(async ({ where }: { where: RecordShape }) => {
      const found = state.apiKeys.find(apiKeyWhere(where));
      return found ? { ...found } : null;
    }),
    findUnique: vi.fn(async ({ where }: { where: { keyHash: string } }) => {
      const found = state.apiKeys.find((key) => key.keyHash === where.keyHash);
      if (!found) return null;
      const agentRow = state.agents.find((row) => row.uuid === found.agentUuid);
      return { ...found, agent: agentRow ? { ...agentRow } : null };
    }),
    create: vi.fn(async ({ data }: { data: RecordShape }) => {
      const row: RecordShape = {
        uuid: `created-key-${state.keySeq++}`,
        lastUsed: null,
        revokedAt: null,
        createdAt: new Date(),
        ...data,
      };
      state.apiKeys.push(row);
      return { ...row };
    }),
    update: vi.fn(async ({ where, data }: { where: { uuid: string }; data: RecordShape }) => {
      const index = state.apiKeys.findIndex((row) => row.uuid === where.uuid);
      if (index < 0) throw new Error("api key not found");
      state.apiKeys[index] = { ...state.apiKeys[index], ...data };
      return {
        ...state.apiKeys[index],
        agent: state.agents.find((row) => row.uuid === state.apiKeys[index].agentUuid),
      };
    }),
  };

  Object.assign(db, {
    company,
    user,
    agent,
    apiKey,
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (fn: (tx: Record<string, unknown>) => Promise<unknown>) => fn(db)),
  });
}

function request(
  path: string,
  method = "GET",
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return new NextRequest(`https://example.test${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function ctx(): { params: Promise<{ uuid: string }> };
function ctx(extra: { agentUuid: string }): { params: Promise<{ uuid: string; agentUuid: string }> };
function ctx(extra: { keyUuid: string }): { params: Promise<{ uuid: string; keyUuid: string }> };
function ctx(extra: Record<string, string> = {}) {
  return { params: Promise.resolve({ uuid: companyA, ...extra }) };
}

function seedBaseline() {
  state.companies.set(companyA, { uuid: companyA, name: "Company A", localAuthEnabled: true, oidcEnabled: false });
  state.companies.set(companyB, { uuid: companyB, name: "Company B", localAuthEnabled: true, oidcEnabled: false });
  state.users.push(
    { uuid: ownerA, companyUuid: companyA, email: "owner@a.test", authType: "local", localCredentialEnabled: true, status: "active", deletedAt: null },
    { uuid: ownerA2, companyUuid: companyA, email: "owner2@a.test", authType: "local", localCredentialEnabled: true, status: "active", deletedAt: null },
    { uuid: "owner-invited", companyUuid: companyA, email: "invited@a.test", authType: "local", localCredentialEnabled: true, status: "invited", deletedAt: null },
    { uuid: "owner-disabled", companyUuid: companyA, email: "disabled@a.test", authType: "local", localCredentialEnabled: true, status: "disabled", deletedAt: null },
    { uuid: "owner-deleted", companyUuid: companyA, email: "deleted@a.test", authType: "local", localCredentialEnabled: true, status: "deleted", deletedAt: now },
    { uuid: "owner-b", companyUuid: companyB, email: "owner@b.test", authType: "local", localCredentialEnabled: true, status: "active", deletedAt: null },
  );
  state.agents.push(
    {
      uuid: agentA,
      companyUuid: companyA,
      name: "Agent A",
      roles: ["developer_agent"],
      permissions: [],
      persona: "Persona A",
      systemPrompt: "Prompt A",
      ownerUuid: ownerA,
      lastActiveAt: null,
      createdAt: now,
    },
    {
      uuid: agentB,
      companyUuid: companyB,
      name: "Agent B",
      roles: ["admin_agent"],
      permissions: [],
      persona: null,
      systemPrompt: null,
      ownerUuid: "owner-b",
      lastActiveAt: null,
      createdAt: now,
    },
  );
  state.apiKeys.push({
    uuid: keyB,
    companyUuid: companyB,
    agentUuid: agentB,
    keyHash: "stored-hash-b",
    keyPrefix: "cho_bbbb...bbbb",
    name: "Foreign key",
    lastUsed: null,
    expiresAt: null,
    revokedAt: null,
    createdAt: now,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  state.companies.clear();
  state.users.length = 0;
  state.agents.length = 0;
  state.apiKeys.length = 0;
  state.agentSeq = 1;
  state.keySeq = 1;
  seedBaseline();
  installDb();
  mocks.superAdmin.mockResolvedValue(root);
  mocks.session.mockResolvedValue({ type: "user", companyUuid: companyA, actorUuid: ownerA });
  mocks.releaseAgentAssignments.mockResolvedValue({
    releasedTaskUuids: ["task-1"],
    releasedIdeaUuids: [],
    publish: mocks.releasePublish,
  });
});

describe("Superadmin Agent/API-key route authorization", () => {
  it.each([
    ["GET agents", () => listAgents(request(`/api/admin/companies/${companyA}/accounts/agents`), ctx())],
    ["POST agents", () => createAgent(request(`/api/admin/companies/${companyA}/accounts/agents`, "POST", { name: "X", ownerUuid: ownerA }), ctx())],
    ["GET agent", () => getAgent(request(`/api/admin/companies/${companyA}/accounts/agents/${agentA}`), ctx({ agentUuid: agentA }))],
    ["PATCH agent", () => updateAgent(request(`/api/admin/companies/${companyA}/accounts/agents/${agentA}`, "PATCH", { name: "X" }), ctx({ agentUuid: agentA }))],
    ["DELETE agent", () => deleteAgent(request(`/api/admin/companies/${companyA}/accounts/agents/${agentA}`, "DELETE"), ctx({ agentUuid: agentA }))],
    ["GET api-keys", () => listApiKeys(request(`/api/admin/companies/${companyA}/accounts/api-keys`), ctx())],
    ["POST api-keys", () => createApiKey(request(`/api/admin/companies/${companyA}/accounts/api-keys`, "POST", { agentUuid: agentA }), ctx())],
    ["PATCH api-key", () => updateApiKey(request(`/api/admin/companies/${companyA}/accounts/api-keys/${keyB}`, "PATCH", { name: "X" }), ctx({ keyUuid: keyB }))],
    ["DELETE api-key", () => revokeApiKey(request(`/api/admin/companies/${companyA}/accounts/api-keys/${keyB}`, "DELETE"), ctx({ keyUuid: keyB }))],
  ])("%s requires the Superadmin cookie even with a human session or Agent bearer", async (_name, call) => {
    mocks.superAdmin.mockResolvedValue(null);
    const response = await call();
    expect(response.status).toBe(401);
    expect(mocks.superAdmin).toHaveBeenCalled();
    expect(mocks.session).not.toHaveBeenCalled();
    expect((mocks.db.$transaction as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    expect(mocks.releaseAgentAssignments).not.toHaveBeenCalled();
    expect(mocks.publishAccountAccessChanged).not.toHaveBeenCalled();

    const bearerResponse = await call();
    expect(bearerResponse.status).toBe(401);
  });

  it("rejects ordinary users and Agent keys through the real route auth gate", async () => {
    mocks.superAdmin.mockResolvedValue(null);
    const response = await listAgents(
      request(`/api/admin/companies/${companyA}/accounts/agents`, "GET", undefined, {
        authorization: "Bearer cho_not_a_superadmin_key",
      }),
      ctx(),
    );
    expect(response.status).toBe(401);
    expect(mocks.session).not.toHaveBeenCalled();
  });
});

describe("Superadmin Agent administration routes through real guards/service", () => {
  it("lists, creates, reads, edits, and reassigns company-scoped Agents with no-store", async () => {
    const list = await listAgents(
      request(`/api/admin/companies/${companyA}/accounts/agents?page=1&pageSize=10`),
      ctx(),
    );
    expect(list.status).toBe(200);
    expect(list.headers.get("cache-control")).toBe("no-store");
    const listBody = await list.json();
    expect(listBody.data.map((item: { uuid: string }) => item.uuid)).toEqual([agentA]);
    expect(listBody.data[0].effectivePermissions).toContain("task:write");
    expect(JSON.stringify(listBody)).not.toContain("stored-hash");

    const created = await createAgent(
      request(`/api/admin/companies/${companyA}/accounts/agents`, "POST", {
        name: " New Agent ",
        ownerUuid: ownerA,
        roles: ["pm_agent"],
        permissions: ["idea:write"],
        persona: " Persona ",
        systemPrompt: " Prompt ",
      }),
      ctx(),
    );
    expect(created.status).toBe(200);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const createdBody = await created.json();
    expect(createdBody.data).toMatchObject({
      name: "New Agent",
      ownerUuid: ownerA,
      roles: ["pm_agent"],
      permissions: ["idea:write"],
      persona: "Persona",
      systemPrompt: "Prompt",
    });
    expect(createdBody.data.effectivePermissions).toEqual(
      expect.arrayContaining(["idea:write", "proposal:write", "task:write"]),
    );
    const createdUuid = createdBody.data.uuid as string;

    const detail = await getAgent(
      request(`/api/admin/companies/${companyA}/accounts/agents/${createdUuid}`),
      ctx({ agentUuid: createdUuid }),
    );
    expect(detail.status).toBe(200);
    expect(detail.headers.get("cache-control")).toBe("no-store");
    expect((await detail.json()).data).toMatchObject({
      uuid: createdUuid,
      systemPrompt: "Prompt",
      apiKeys: [],
    });

    const updated = await updateAgent(
      request(`/api/admin/companies/${companyA}/accounts/agents/${createdUuid}`, "PATCH", {
        roles: ["developer_agent"],
        permissions: ["document:write"],
        ownerUuid: ownerA2,
      }),
      ctx({ agentUuid: createdUuid }),
    );
    expect(updated.status).toBe(200);
    expect(updated.headers.get("cache-control")).toBe("no-store");
    const updatedBody = await updated.json();
    expect(updatedBody.data).toMatchObject({
      roles: ["developer_agent"],
      permissions: ["document:write"],
      ownerUuid: ownerA2,
    });
    expect(updatedBody.data.effectivePermissions).toEqual(
      expect.arrayContaining(["task:write", "document:write"]),
    );
    expect(mocks.publishAccountAccessChanged).toHaveBeenCalledWith({
      companyUuid: companyA,
      agentUuid: createdUuid,
    });
  });

  it("rejects invalid and cross-company owner assignments and validates input", async () => {
    for (const invalidOwner of ["owner-invited", "owner-disabled", "owner-deleted", "owner-b", "missing"]) {
      const response = await updateAgent(
        request(`/api/admin/companies/${companyA}/accounts/agents/${agentA}`, "PATCH", { ownerUuid: invalidOwner }),
        ctx({ agentUuid: agentA }),
      );
      expect(response.status).toBe(400);
    }
    expect(state.agents.find((row) => row.uuid === agentA)?.ownerUuid).toBe(ownerA);
    expect(mocks.publishAccountAccessChanged).not.toHaveBeenCalled();

    const badName = await createAgent(
      request(`/api/admin/companies/${companyA}/accounts/agents`, "POST", { name: " ", ownerUuid: ownerA }),
      ctx(),
    );
    expect(badName.status).toBe(422);

    const badPermission = await updateAgent(
      request(`/api/admin/companies/${companyA}/accounts/agents/${agentA}`, "PATCH", { permissions: ["nope:write"] }),
      ctx({ agentUuid: agentA }),
    );
    expect(badPermission.status).toBe(400);
    expect(await badPermission.json()).toEqual({
      success: false,
      error: { code: "BAD_REQUEST", message: "Invalid permission: nope:write", details: undefined },
    });

    const unknownField = await updateAgent(
      request(`/api/admin/companies/${companyA}/accounts/agents/${agentA}`, "PATCH", { ownerUuid: ownerA2, companyUuid: companyB }),
      ctx({ agentUuid: agentA }),
    );
    expect(unknownField.status).toBe(400);

    const badPagination = await listAgents(
      request(`/api/admin/companies/${companyA}/accounts/agents?page=NaN&pageSize=101`),
      ctx(),
    );
    expect(badPagination.status).toBe(400);
  });

  it("denies cross-tenant Agent reads/edits/deletes and missing companies as not found", async () => {
    const foreignDetail = await getAgent(
      request(`/api/admin/companies/${companyA}/accounts/agents/${agentB}`),
      ctx({ agentUuid: agentB }),
    );
    expect(foreignDetail.status).toBe(404);

    const foreignEdit = await updateAgent(
      request(`/api/admin/companies/${companyA}/accounts/agents/${agentB}`, "PATCH", { name: "Hijacked" }),
      ctx({ agentUuid: agentB }),
    );
    expect(foreignEdit.status).toBe(404);
    expect(state.agents.find((row) => row.uuid === agentB)?.name).toBe("Agent B");

    const foreignDelete = await deleteAgent(
      request(`/api/admin/companies/${companyA}/accounts/agents/${agentB}`, "DELETE"),
      ctx({ agentUuid: agentB }),
    );
    expect(foreignDelete.status).toBe(404);
    expect(state.agents.some((row) => row.uuid === agentB)).toBe(true);
    expect(mocks.releaseAgentAssignments).not.toHaveBeenCalled();
    expect(mocks.publishAccountAccessChanged).not.toHaveBeenCalled();

    const missingCompany = await listAgents(
      request("/api/admin/companies/missing/accounts/agents"),
      { params: Promise.resolve({ uuid: "missing" }) },
    );
    expect(missingCompany.status).toBe(404);
    expect((await missingCompany.json()).error.message).toBe("Company not found");
  });

  it("deletes an Agent through assignment release/cascade semantics and publishes after commit", async () => {
    state.apiKeys.push({
      uuid: "key-a-to-delete",
      companyUuid: companyA,
      agentUuid: agentA,
      keyHash: "hash-a",
      keyPrefix: "cho_aaaa...aaaa",
      name: "A key",
      lastUsed: null,
      expiresAt: null,
      revokedAt: null,
      createdAt: now,
    });

    const response = await deleteAgent(
      request(`/api/admin/companies/${companyA}/accounts/agents/${agentA}`, "DELETE"),
      ctx({ agentUuid: agentA }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ success: true, data: { deleted: true } });
    expect(mocks.releaseAgentAssignments).toHaveBeenCalledWith(
      companyA,
      agentA,
      root.email,
      mocks.db,
      "super_admin",
    );
    expect(mocks.releasePublish).toHaveBeenCalled();
    expect(mocks.publishAccountAccessChanged).toHaveBeenCalledWith({
      companyUuid: companyA,
      agentUuid: agentA,
    });
    expect(state.agents.some((row) => row.uuid === agentA)).toBe(false);
    expect(state.apiKeys.some((row) => row.agentUuid === agentA)).toBe(false);
  });
});

describe("Superadmin API-key administration routes and auth semantics", () => {
  async function createKeyForAgent() {
    const response = await createApiKey(
      request(`/api/admin/companies/${companyA}/accounts/api-keys`, "POST", {
        agentUuid: agentA,
        name: " CI key ",
        expiresAt: "2027-01-01T00:00:00.000Z",
      }),
      ctx(),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const body = await response.json();
    const rawKey = body.data.key as string;
    const stored = state.apiKeys.find((row) => row.uuid === body.data.uuid)!;
    expect(rawKey).toMatch(/^cho_/);
    expect(stored.keyHash).toBeDefined();
    expect(JSON.stringify(body)).not.toContain(stored.keyHash as string);
    expect(JSON.stringify(body)).not.toContain("keyHash");
    return { body, rawKey, storedHash: stored.keyHash as string };
  }

  it("issues raw keys once, lists/edits only metadata, and never exposes hashes or raw keys again", async () => {
    const { body, rawKey, storedHash } = await createKeyForAgent();
    expect(body.data).toMatchObject({
      name: "CI key",
      agent: { uuid: agentA, name: "Agent A", roles: ["developer_agent"] },
      lastUsed: null,
      expiresAt: "2027-01-01T00:00:00.000Z",
    });
    expect(body.data.prefix).toMatch(/^cho_[A-Za-z0-9_-]{4}\.\.\.[A-Za-z0-9_-]{4}$/);

    const list = await listApiKeys(
      request(`/api/admin/companies/${companyA}/accounts/api-keys?page=1&pageSize=10&agentUuid=${agentA}`),
      ctx(),
    );
    expect(list.status).toBe(200);
    expect(list.headers.get("cache-control")).toBe("no-store");
    const listBody = await list.json();
    expect(listBody.data).toHaveLength(1);
    expect(listBody.data[0]).toMatchObject({
      uuid: body.data.uuid,
      prefix: body.data.prefix,
      name: "CI key",
      agent: { uuid: agentA, name: "Agent A", roles: ["developer_agent"] },
    });
    expect(JSON.stringify(listBody)).not.toContain(rawKey);
    expect(JSON.stringify(listBody)).not.toContain(storedHash);
    expect(JSON.stringify(listBody)).not.toContain("keyHash");

    const metadata = await updateApiKey(
      request(`/api/admin/companies/${companyA}/accounts/api-keys/${body.data.uuid}`, "PATCH", {
        name: " Renamed ",
      }),
      ctx({ keyUuid: body.data.uuid }),
    );
    expect(metadata.status).toBe(200);
    expect(metadata.headers.get("cache-control")).toBe("no-store");
    const metadataBody = await metadata.json();
    expect(metadataBody.data).toMatchObject({ name: "Renamed" });
    expect(JSON.stringify(metadataBody)).not.toContain(storedHash);
    expect(mocks.publishAccountAccessChanged).not.toHaveBeenCalled();

    const expiry = await updateApiKey(
      request(`/api/admin/companies/${companyA}/accounts/api-keys/${body.data.uuid}`, "PATCH", {
        expiresAt: null,
      }),
      ctx({ keyUuid: body.data.uuid }),
    );
    expect(expiry.status).toBe(200);
    expect((await expiry.json()).data.expiresAt).toBeNull();
    expect(mocks.publishAccountAccessChanged).toHaveBeenCalledWith({
      companyUuid: companyA,
      keyUuid: body.data.uuid,
    });
    expect(state.apiKeys.find((row) => row.uuid === body.data.uuid)?.keyHash).toBe(storedHash);

    const secretField = await updateApiKey(
      request(`/api/admin/companies/${companyA}/accounts/api-keys/${body.data.uuid}`, "PATCH", {
        keyHash: "attacker-choice",
      }),
      ctx({ keyUuid: body.data.uuid }),
    );
    expect(secretField.status).toBe(400);
    expect(state.apiKeys.find((row) => row.uuid === body.data.uuid)?.keyHash).toBe(storedHash);

    const invalidExpiry = await updateApiKey(
      request(`/api/admin/companies/${companyA}/accounts/api-keys/${body.data.uuid}`, "PATCH", {
        expiresAt: "not-a-date",
      }),
      ctx({ keyUuid: body.data.uuid }),
    );
    expect(invalidExpiry.status).toBe(422);
  });

  it("invalidates owned-key eligibility when the owner is disabled or removed", async () => {
    const { rawKey } = await createKeyForAgent();
    expect((await validateApiKey(rawKey)).valid).toBe(true);

    const owner = state.users.find((row) => row.uuid === ownerA)!;
    owner.status = "disabled";
    expect(await validateApiKey(rawKey)).toEqual({ valid: false, error: "Agent owner is not eligible" });

    owner.status = "deleted";
    owner.deletedAt = now;
    expect(await validateApiKey(rawKey)).toEqual({ valid: false, error: "Agent owner is not eligible" });

    owner.status = "active";
    owner.deletedAt = null;
    expect((await validateApiKey(rawKey)).valid).toBe(true);
  });

  it("revokes immediately, publishes the change, and rejects subsequent edits", async () => {
    const { body, rawKey } = await createKeyForAgent();
    expect((await validateApiKey(rawKey)).valid).toBe(true);

    const revoked = await revokeApiKey(
      request(`/api/admin/companies/${companyA}/accounts/api-keys/${body.data.uuid}`, "DELETE"),
      ctx({ keyUuid: body.data.uuid }),
    );
    expect(revoked.status).toBe(200);
    expect(revoked.headers.get("cache-control")).toBe("no-store");
    expect(await revoked.json()).toEqual({ success: true, data: { revoked: true } });
    expect(mocks.publishAccountAccessChanged).toHaveBeenCalledWith({
      companyUuid: companyA,
      keyUuid: body.data.uuid,
    });
    expect(state.apiKeys.find((row) => row.uuid === body.data.uuid)?.revokedAt).toBeInstanceOf(Date);
    expect(await validateApiKey(rawKey)).toEqual({ valid: false, error: "API key has been revoked" });

    const editAfterRevoke = await updateApiKey(
      request(`/api/admin/companies/${companyA}/accounts/api-keys/${body.data.uuid}`, "PATCH", { name: "Nope" }),
      ctx({ keyUuid: body.data.uuid }),
    );
    expect(editAfterRevoke.status).toBe(400);

    const listAfterRevoke = await listApiKeys(
      request(`/api/admin/companies/${companyA}/accounts/api-keys`),
      ctx(),
    );
    expect((await listAfterRevoke.json()).data).toEqual([]);
  });

  it("denies cross-tenant key issuance, edits, revocation, and missing Agent targets", async () => {
    const foreignIssue = await createApiKey(
      request(`/api/admin/companies/${companyA}/accounts/api-keys`, "POST", { agentUuid: agentB }),
      ctx(),
    );
    expect(foreignIssue.status).toBe(404);
    expect(state.apiKeys.filter((row) => row.agentUuid === agentB)).toHaveLength(1);

    const foreignEdit = await updateApiKey(
      request(`/api/admin/companies/${companyA}/accounts/api-keys/${keyB}`, "PATCH", { name: "Hijack" }),
      ctx({ keyUuid: keyB }),
    );
    expect(foreignEdit.status).toBe(404);

    const foreignRevoke = await revokeApiKey(
      request(`/api/admin/companies/${companyA}/accounts/api-keys/${keyB}`, "DELETE"),
      ctx({ keyUuid: keyB }),
    );
    expect(foreignRevoke.status).toBe(404);
    const foreignKey = state.apiKeys.find((row) => row.uuid === keyB)!;
    expect(foreignKey.name).toBe("Foreign key");
    expect(foreignKey.revokedAt).toBeNull();
    expect(mocks.publishAccountAccessChanged).not.toHaveBeenCalled();
  });

  it("handles malformed JSON without writes or reflected raw input", async () => {
    const response = await createApiKey(
      new NextRequest(`https://example.test/api/admin/companies/${companyA}/accounts/api-keys`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"keyHash":"sensitive',
      }),
      ctx(),
    );
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).not.toContain("sensitive");
    expect(state.apiKeys.filter((row) => row.companyUuid === companyA)).toHaveLength(0);
  });
});
