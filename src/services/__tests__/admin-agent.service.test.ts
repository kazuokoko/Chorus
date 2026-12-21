import { beforeEach, describe, expect, it, vi } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(),
  $queryRaw: vi.fn(),
  company: { findUnique: vi.fn() },
  user: { findFirst: vi.fn() },
  agent: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    count: vi.fn(),
  },
  apiKey: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    count: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockPublishEvent = vi.hoisted(() => vi.fn());
vi.mock("@/lib/account-access-events", () => ({
  publishAccountAccessChanged: (...args: unknown[]) => mockPublishEvent(...args),
}));

const mockReleasePublish = vi.hoisted(() => vi.fn());
const mockReleaseAgentAssignments = vi.hoisted(() => vi.fn());
vi.mock("@/services/agent-assignment-release.service", () => ({
  releaseAgentAssignments: (...args: unknown[]) => mockReleaseAgentAssignments(...args),
}));

import {
  createAdminAgent,
  createAdminApiKey,
  deleteAdminAgent,
  getAdminAgent,
  listAdminAgents,
  listAdminApiKeys,
  revokeAdminApiKey,
  updateAdminAgent,
  updateAdminApiKey,
} from "@/services/admin-agent.service";

const root = { type: "super_admin" as const, email: "root@example.com" };
const companyUuid = "company-a";
const foreignCompanyUuid = "company-b";
const ownerUuid = "user-owner";
const agentUuid = "agent-1";
const keyUuid = "key-1";
const now = new Date("2026-12-21T00:00:00.000Z");

function agentRecord(overrides: Record<string, unknown> = {}) {
  return {
    uuid: agentUuid,
    name: "Dev Agent",
    roles: ["developer_agent"],
    permissions: ["proposal:write"],
    persona: "Helpful",
    systemPrompt: "Be concise",
    ownerUuid,
    lastActiveAt: null,
    createdAt: now,
    ...overrides,
  };
}

function keyRecord(overrides: Record<string, unknown> = {}) {
  return {
    uuid: keyUuid,
    keyPrefix: "cho_abcd...wxyz",
    name: "CI key",
    lastUsed: null,
    expiresAt: null,
    revokedAt: null,
    createdAt: now,
    keyHash: "stored-secret-hash",
    agent: { uuid: agentUuid, name: "Dev Agent", roles: ["developer_agent"] },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.$transaction.mockImplementation(async (fn: (tx: typeof mockPrisma) => Promise<unknown>) => fn(mockPrisma));
  mockPrisma.$queryRaw.mockResolvedValue([]);
  mockPrisma.company.findUnique.mockImplementation(async ({ where }: { where: { uuid: string } }) =>
    where.uuid === companyUuid || where.uuid === foreignCompanyUuid ? { uuid: where.uuid } : null,
  );
  mockPrisma.user.findFirst.mockResolvedValue({ uuid: ownerUuid });
  mockReleaseAgentAssignments.mockResolvedValue({
    releasedTaskUuids: ["task-1"],
    releasedIdeaUuids: [],
    publish: mockReleasePublish,
  });
});

describe("admin agent service authorization and scoping", () => {
  it.each([
    ["listAgents", () => listAdminAgents({ type: "user", companyUuid, actorUuid: "u" } as never, companyUuid)],
    ["getAgent", () => getAdminAgent({ type: "agent", companyUuid, actorUuid: "a" } as never, companyUuid, agentUuid)],
    ["createAgent", () => createAdminAgent({ type: "user", companyUuid, actorUuid: "u" } as never, companyUuid, { name: "A", ownerUuid })],
    ["updateAgent", () => updateAdminAgent({ type: "user", companyUuid, actorUuid: "u" } as never, companyUuid, agentUuid, { name: "A" })],
    ["deleteAgent", () => deleteAdminAgent({ type: "user", companyUuid, actorUuid: "u" } as never, companyUuid, agentUuid)],
    ["listApiKeys", () => listAdminApiKeys({ type: "user", companyUuid, actorUuid: "u" } as never, companyUuid)],
    ["createApiKey", () => createAdminApiKey({ type: "user", companyUuid, actorUuid: "u" } as never, companyUuid, { agentUuid })],
    ["updateApiKey", () => updateAdminApiKey({ type: "user", companyUuid, actorUuid: "u" } as never, companyUuid, keyUuid, { name: "x" })],
    ["revokeApiKey", () => revokeAdminApiKey({ type: "user", companyUuid, actorUuid: "u" } as never, companyUuid, keyUuid)],
  ])("%s requires a Superadmin", async (_name, call) => {
    await expect(call()).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.agent.create).not.toHaveBeenCalled();
    expect(mockPrisma.apiKey.create).not.toHaveBeenCalled();
  });

  it("rejects a missing target company for reads and mutations", async () => {
    await expect(listAdminAgents(root, "missing")).rejects.toMatchObject({ status: 404, message: "Company not found" });
    await expect(createAdminAgent(root, "missing", { name: "A", ownerUuid })).rejects.toMatchObject({ status: 404, message: "Company not found" });
    expect(mockPrisma.agent.create).not.toHaveBeenCalled();
  });

  it("rejects invalid pagination before touching data", async () => {
    await expect(listAdminAgents(root, companyUuid, Number.NaN, 20)).rejects.toMatchObject({ status: 400 });
    await expect(listAdminApiKeys(root, companyUuid, 1, 101)).rejects.toMatchObject({ status: 400 });
    expect(mockPrisma.agent.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.apiKey.findMany).not.toHaveBeenCalled();
  });
});

describe("admin agent CRUD", () => {
  it("lists company-scoped agents with effective permissions and counts", async () => {
    mockPrisma.agent.findMany.mockResolvedValue([
      { ...agentRecord(), _count: { apiKeys: 2 } },
    ]);
    mockPrisma.agent.count.mockResolvedValue(1);

    const result = await listAdminAgents(root, companyUuid, 2, 10);

    expect(result.total).toBe(1);
    expect(result.agents[0]).toMatchObject({
      uuid: agentUuid,
      roles: ["developer_agent"],
      permissions: ["proposal:write"],
      persona: "Helpful",
      ownerUuid,
      apiKeyCount: 2,
    });
    expect(result.agents[0].effectivePermissions).toEqual(
      expect.arrayContaining(["task:write", "proposal:write"]),
    );
    expect(result.agents[0]).not.toHaveProperty("systemPrompt");
    expect(mockPrisma.agent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { companyUuid }, skip: 10, take: 10 }),
    );
  });

  it("returns scoped agent detail with safe active-key metadata", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue(agentRecord({
      apiKeys: [keyRecord()],
    }));

    const result = await getAdminAgent(root, companyUuid, agentUuid);

    expect(result).toMatchObject({
      uuid: agentUuid,
      systemPrompt: "Be concise",
      effectivePermissions: expect.arrayContaining(["task:write", "proposal:write"]),
    });
    expect(result.apiKeys).toEqual([{
      uuid: keyUuid,
      prefix: "cho_abcd...wxyz",
      name: "CI key",
      lastUsed: null,
      expiresAt: null,
      createdAt: now.toISOString(),
    }]);
    expect(JSON.stringify(result)).not.toContain("stored-secret-hash");
    expect(JSON.stringify(result)).not.toContain("keyHash");
    expect(mockPrisma.agent.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { uuid: agentUuid, companyUuid } }),
    );
  });

  it("returns 404 when an agent is outside the target company", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue(null);
    await expect(getAdminAgent(root, companyUuid, "foreign-agent")).rejects.toMatchObject({ status: 404 });
    await expect(updateAdminAgent(root, companyUuid, "foreign-agent", { name: "X" })).rejects.toMatchObject({ status: 404 });
  });

  it("creates an agent for an active undeleted same-company owner", async () => {
    mockPrisma.agent.create.mockResolvedValue(agentRecord({ roles: ["developer_agent"], permissions: [] }));

    const result = await createAdminAgent(root, companyUuid, {
      name: "  Dev Agent  ",
      ownerUuid,
      persona: " Helpful ",
      systemPrompt: " Be concise ",
    });

    expect(mockPrisma.$queryRaw).toHaveBeenCalled();
    expect(mockPrisma.user.findFirst).toHaveBeenCalledWith({
      where: { uuid: ownerUuid, companyUuid, status: "active", deletedAt: null },
      select: { uuid: true },
    });
    expect(mockPrisma.agent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: {
        companyUuid,
        name: "Dev Agent",
        roles: ["developer_agent"],
        permissions: [],
        persona: "Helpful",
        systemPrompt: "Be concise",
        ownerUuid,
      },
    }));
    expect(result).toMatchObject({
      uuid: agentUuid,
      roles: ["developer_agent"],
      permissions: [],
      ownerUuid,
      apiKeyCount: 0,
    });
    expect(result.effectivePermissions).toContain("task:write");
  });

  it("rejects inactive, deleted, or cross-company owners on create and reassignment", async () => {
    mockPrisma.user.findFirst.mockResolvedValueOnce(null);
    await expect(createAdminAgent(root, companyUuid, { name: "A", ownerUuid: "bad-owner" }))
      .rejects.toMatchObject({ status: 400, message: "Owner must be an active, undeleted user in this company" });
    expect(mockPrisma.agent.create).not.toHaveBeenCalled();

    mockPrisma.agent.findFirst.mockResolvedValue({ uuid: agentUuid });
    mockPrisma.user.findFirst.mockResolvedValueOnce(null);
    await expect(updateAdminAgent(root, companyUuid, agentUuid, { ownerUuid: "bad-owner" }))
      .rejects.toMatchObject({ status: 400 });
    expect(mockPrisma.agent.update).not.toHaveBeenCalled();
  });

  it("validates agent name, roles, permissions, and strict input shape", async () => {
    await expect(createAdminAgent(root, companyUuid, { name: "  ", ownerUuid }))
      .rejects.toMatchObject({ status: 422, code: "VALIDATION_ERROR" });
    await expect(createAdminAgent(root, companyUuid, { name: "A", ownerUuid, roles: ["developer"] }))
      .rejects.toMatchObject({ status: 422 });
    await expect(createAdminAgent(root, companyUuid, { name: "A", ownerUuid, permissions: ["bad:bit"] }))
      .rejects.toMatchObject({ status: 400, message: "Invalid permission: bad:bit" });
    await expect(createAdminAgent(root, companyUuid, { name: "A", ownerUuid, unexpected: true }))
      .rejects.toMatchObject({ status: 400 });
    await expect(updateAdminAgent(root, companyUuid, agentUuid, {}))
      .rejects.toMatchObject({ status: 400 });
    await expect(updateAdminAgent(root, companyUuid, agentUuid, { roles: [] }))
      .rejects.toMatchObject({ status: 422 });
    expect(mockPrisma.agent.create).not.toHaveBeenCalled();
    expect(mockPrisma.agent.update).not.toHaveBeenCalled();
  });

  it("updates roles/custom permissions and publishes an account-access change", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({ uuid: agentUuid });
    mockPrisma.agent.update.mockResolvedValue(agentRecord({
      roles: ["pm_agent"],
      permissions: ["document:write"],
    }));

    const result = await updateAdminAgent(root, companyUuid, agentUuid, {
      roles: ["pm_agent"],
      permissions: ["document:write"],
    });

    expect(result.effectivePermissions).toEqual(
      expect.arrayContaining(["idea:write", "document:write", "task:write"]),
    );
    expect(mockPrisma.agent.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { uuid: agentUuid },
      data: { roles: ["pm_agent"], permissions: ["document:write"] },
    }));
    expect(mockPublishEvent).toHaveBeenCalledWith({ companyUuid, agentUuid });
  });

  it("reassigns owner only after validating same-company active user and publishes change", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({ uuid: agentUuid });
    mockPrisma.agent.update.mockResolvedValue(agentRecord({ ownerUuid: "user-two" }));

    const result = await updateAdminAgent(root, companyUuid, agentUuid, { ownerUuid: "user-two" });

    expect(result.ownerUuid).toBe("user-two");
    expect(mockPrisma.user.findFirst).toHaveBeenCalledWith({
      where: { uuid: "user-two", companyUuid, status: "active", deletedAt: null },
      select: { uuid: true },
    });
    expect(mockPublishEvent).toHaveBeenCalledWith({ companyUuid, agentUuid });
  });

  it("does not publish access-change events for metadata-only agent edits", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({ uuid: agentUuid });
    mockPrisma.agent.update.mockResolvedValue(agentRecord({ name: "Renamed", persona: null }));

    await updateAdminAgent(root, companyUuid, agentUuid, { name: "Renamed", persona: "  " });

    expect(mockPrisma.agent.update).toHaveBeenCalledWith(expect.objectContaining({
      data: { name: "Renamed", persona: null },
    }));
    expect(mockPublishEvent).not.toHaveBeenCalled();
  });

  it("deletes through shared release/cascade semantics as the Superadmin actor", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({ uuid: agentUuid });
    mockPrisma.agent.delete.mockResolvedValue(agentRecord());

    const result = await deleteAdminAgent(root, companyUuid, agentUuid);

    expect(result).toEqual({ deleted: true });
    expect(mockReleaseAgentAssignments).toHaveBeenCalledWith(
      companyUuid,
      agentUuid,
      "root@example.com",
      mockPrisma,
      "super_admin",
    );
    expect(mockPrisma.agent.delete).toHaveBeenCalledWith({ where: { uuid: agentUuid } });
    expect(mockPublishEvent).toHaveBeenCalledWith({ companyUuid, agentUuid });
    expect(mockReleasePublish).toHaveBeenCalled();
  });

  it("returns 404 and publishes nothing when deleting an agent outside the target company", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue(null);

    await expect(deleteAdminAgent(root, companyUuid, "foreign-agent")).rejects.toMatchObject({ status: 404 });
    expect(mockReleaseAgentAssignments).not.toHaveBeenCalled();
    expect(mockPrisma.agent.delete).not.toHaveBeenCalled();
    expect(mockPublishEvent).not.toHaveBeenCalled();
    expect(mockReleasePublish).not.toHaveBeenCalled();
  });

  it("does not publish events when the delete transaction fails", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({ uuid: agentUuid });
    mockPrisma.agent.delete.mockRejectedValue(new Error("boom"));

    await expect(deleteAdminAgent(root, companyUuid, agentUuid)).rejects.toMatchObject({
      status: 500,
      message: "Agent administration operation failed",
    });
    expect(mockPublishEvent).not.toHaveBeenCalled();
    expect(mockReleasePublish).not.toHaveBeenCalled();
  });
});

describe("admin API-key administration", () => {
  it("lists non-revoked company keys without exposing hashes", async () => {
    mockPrisma.apiKey.findMany.mockResolvedValue([keyRecord()]);
    mockPrisma.apiKey.count.mockResolvedValue(1);

    const result = await listAdminApiKeys(root, companyUuid, 1, 20, agentUuid);

    expect(result.total).toBe(1);
    expect(result.apiKeys[0]).toEqual({
      uuid: keyUuid,
      prefix: "cho_abcd...wxyz",
      name: "CI key",
      agent: { uuid: agentUuid, name: "Dev Agent", roles: ["developer_agent"] },
      lastUsed: null,
      expiresAt: null,
      createdAt: now.toISOString(),
    });
    expect(JSON.stringify(result)).not.toContain("stored-secret-hash");
    expect(JSON.stringify(result)).not.toContain("keyHash");
    expect(mockPrisma.apiKey.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { companyUuid, revokedAt: null, agentUuid },
      skip: 0,
      take: 20,
    }));
  });

  it("issues a key once with raw key material but never returns the stored hash", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({ uuid: agentUuid, name: "Dev Agent", roles: ["developer_agent"] });
    mockPrisma.apiKey.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      uuid: keyUuid,
      keyPrefix: data.keyPrefix,
      name: data.name,
      expiresAt: data.expiresAt,
      createdAt: now,
    }));

    const result = await createAdminApiKey(root, companyUuid, {
      agentUuid,
      name: " CI key ",
      expiresAt: "2027-01-01T00:00:00.000Z",
    });

    expect(result.key).toMatch(/^cho_/);
    expect(result).toMatchObject({
      uuid: keyUuid,
      prefix: expect.stringMatching(/^cho_[A-Za-z0-9_-]{4}\.\.\.[A-Za-z0-9_-]{4}$/),
      name: "CI key",
      agent: { uuid: agentUuid, name: "Dev Agent", roles: ["developer_agent"] },
      lastUsed: null,
      expiresAt: "2027-01-01T00:00:00.000Z",
      createdAt: now.toISOString(),
    });
    const createData = mockPrisma.apiKey.create.mock.calls[0][0].data;
    expect(createData.keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(result)).not.toContain(createData.keyHash);
    expect(JSON.stringify(result)).not.toContain("keyHash");
  });

  it("rejects cross-company agent key issuance and invalid key inputs", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue(null);
    await expect(createAdminApiKey(root, companyUuid, { agentUuid: "foreign-agent" }))
      .rejects.toMatchObject({ status: 404, message: "Agent not found" });
    expect(mockPrisma.apiKey.create).not.toHaveBeenCalled();

    await expect(createAdminApiKey(root, companyUuid, {}))
      .rejects.toMatchObject({ status: 422 });
    await expect(createAdminApiKey(root, companyUuid, { agentUuid, expiresAt: "not-a-date" }))
      .rejects.toMatchObject({ status: 422 });
    await expect(createAdminApiKey(root, companyUuid, { agentUuid, keyHash: "injected" }))
      .rejects.toMatchObject({ status: 400 });
    expect(mockPrisma.apiKey.create).not.toHaveBeenCalled();
  });

  it("edits only non-secret metadata/expiry and publishes on expiry changes", async () => {
    mockPrisma.apiKey.findFirst.mockResolvedValue({ uuid: keyUuid, revokedAt: null });
    mockPrisma.apiKey.update.mockResolvedValue(keyRecord({
      name: "Renamed key",
      expiresAt: null,
    }));

    const result = await updateAdminApiKey(root, companyUuid, keyUuid, { name: " Renamed key ", expiresAt: null });

    expect(result.name).toBe("Renamed key");
    expect(result.expiresAt).toBeNull();
    expect(JSON.stringify(result)).not.toContain("keyHash");
    expect(mockPrisma.apiKey.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { uuid: keyUuid },
      data: { name: "Renamed key", expiresAt: null },
    }));
    expect(mockPrisma.apiKey.update.mock.calls[0][0].data).not.toHaveProperty("keyHash");
    expect(mockPublishEvent).toHaveBeenCalledWith({ companyUuid, keyUuid });
  });

  it("allows name-only edits without publishing and rejects secret-field mutation", async () => {
    mockPrisma.apiKey.findFirst.mockResolvedValue({ uuid: keyUuid, revokedAt: null });
    mockPrisma.apiKey.update.mockResolvedValue(keyRecord({ name: "Renamed" }));

    await updateAdminApiKey(root, companyUuid, keyUuid, { name: "Renamed" });

    expect(mockPublishEvent).not.toHaveBeenCalled();
    await expect(updateAdminApiKey(root, companyUuid, keyUuid, { keyHash: "new-hash" }))
      .rejects.toMatchObject({ status: 400 });
    expect(mockPrisma.apiKey.update).toHaveBeenCalledTimes(1);
  });

  it("rejects editing a foreign or revoked key", async () => {
    mockPrisma.apiKey.findFirst.mockResolvedValueOnce(null);
    await expect(updateAdminApiKey(root, companyUuid, "foreign-key", { name: "X" }))
      .rejects.toMatchObject({ status: 404 });

    mockPrisma.apiKey.findFirst.mockResolvedValueOnce({ uuid: keyUuid, revokedAt: now });
    await expect(updateAdminApiKey(root, companyUuid, keyUuid, { name: "X" }))
      .rejects.toMatchObject({ status: 400, message: "API Key is already revoked" });
    expect(mockPrisma.apiKey.update).not.toHaveBeenCalled();
  });

  it("revokes a company-scoped key and publishes the account-access change", async () => {
    mockPrisma.apiKey.findFirst.mockResolvedValue({ uuid: keyUuid, revokedAt: null });
    mockPrisma.apiKey.update.mockResolvedValue(keyRecord({ revokedAt: now }));

    const result = await revokeAdminApiKey(root, companyUuid, keyUuid);

    expect(result).toEqual({ revoked: true });
    expect(mockPrisma.apiKey.update).toHaveBeenCalledWith({
      where: { uuid: keyUuid },
      data: { revokedAt: expect.any(Date) },
    });
    expect(mockPublishEvent).toHaveBeenCalledWith({ companyUuid, keyUuid });
  });

  it("rejects revoking a foreign or already-revoked key without publishing", async () => {
    mockPrisma.apiKey.findFirst.mockResolvedValueOnce(null);
    await expect(revokeAdminApiKey(root, companyUuid, "foreign-key"))
      .rejects.toMatchObject({ status: 404 });

    mockPrisma.apiKey.findFirst.mockResolvedValueOnce({ uuid: keyUuid, revokedAt: now });
    await expect(revokeAdminApiKey(root, companyUuid, keyUuid))
      .rejects.toMatchObject({ status: 400 });
    expect(mockPrisma.apiKey.update).not.toHaveBeenCalled();
    expect(mockPublishEvent).not.toHaveBeenCalled();
  });
});
