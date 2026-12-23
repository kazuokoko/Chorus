// src/services/agent.service.ts
// Agent Service Layer (ARCHITECTURE.md §3.1 Service Layer)
// UUID-Based Architecture: All operations use UUIDs

import { prisma } from "@/lib/prisma";
import { generateApiKey } from "@/lib/api-key";
import { computeEffectivePermissions } from "@/lib/authz/permissions";
import type { Permission } from "@/lib/authz/types";
import { releaseAgentAssignments } from "@/services/agent-assignment-release.service";
import { publishAccountAccessChanged } from "@/lib/account-access-events";

/**
 * Transaction-capable Prisma client shape shared by Agent/API-key services.
 * Accepts both the root client and an interactive transaction client.
 * Kiểu client Prisma có thể chạy trong transaction, dùng chung cho dịch vụ Agent/API-key.
 * Chấp nhận cả client gốc lẫn client transaction tương tác.
 */
export type AgentTx = Omit<typeof prisma, "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends">;

export interface AgentListParams {
  companyUuid: string;
  skip: number;
  take: number;
}

export interface AgentCreateParams {
  companyUuid: string;
  name: string;
  roles: string[];
  ownerUuid: string;
  persona?: string | null;
  systemPrompt?: string | null;
  permissions?: string[];
}

export interface AgentUpdateParams {
  name?: string;
  roles?: string[];
  persona?: string | null;
  systemPrompt?: string | null;
  permissions?: string[];
}

export interface ApiKeyCreateParams {
  companyUuid: string;
  agentUuid: string;
  name?: string | null;
  expiresAt?: Date | null;
}

// List agents query
export async function listAgents({ companyUuid, skip, take }: AgentListParams) {
  const [agents, total] = await Promise.all([
    prisma.agent.findMany({
      where: { companyUuid },
      skip,
      take,
      orderBy: { createdAt: "desc" },
      select: {
        uuid: true,
        name: true,
        roles: true,
        permissions: true,
        persona: true,
        ownerUuid: true,
        lastActiveAt: true,
        createdAt: true,
        _count: { select: { apiKeys: true } },
      },
    }),
    prisma.agent.count({ where: { companyUuid } }),
  ]);

  return { agents, total };
}

// Get Agent details
export async function getAgent(companyUuid: string, uuid: string) {
  return prisma.agent.findFirst({
    where: { uuid, companyUuid },
    include: {
      apiKeys: {
        where: { revokedAt: null },
        select: {
          uuid: true,
          keyPrefix: true,
          name: true,
          lastUsed: true,
          expiresAt: true,
          createdAt: true,
        },
      },
    },
  });
}

// Get Agent by UUID (for validation)
export async function getAgentByUuid(companyUuid: string, uuid: string) {
  return prisma.agent.findFirst({
    where: { uuid, companyUuid },
    select: { uuid: true, name: true, roles: true, permissions: true },
  });
}

// Create Agent
export async function createAgent({
  companyUuid,
  name,
  roles,
  ownerUuid,
  persona,
  systemPrompt,
  permissions,
}: AgentCreateParams) {
  return prisma.agent.create({
    data: {
      companyUuid,
      name,
      roles,
      ownerUuid,
      persona,
      systemPrompt,
      ...(permissions !== undefined && { permissions }),
    },
    select: {
      uuid: true,
      name: true,
      roles: true,
      permissions: true,
      persona: true,
      systemPrompt: true,
      ownerUuid: true,
      createdAt: true,
    },
  });
}

// Update Agent (by UUID, optionally scoped by company)
export async function updateAgent(uuid: string, data: AgentUpdateParams, companyUuid?: string) {
  // If companyUuid provided, verify agent belongs to company first
  if (companyUuid) {
    const agent = await prisma.agent.findFirst({
      where: { uuid, companyUuid },
      select: { uuid: true },
    });
    if (!agent) {
      throw new Error("Agent not found");
    }
  }

  const { companyUuid: tenant, ...agent } = await prisma.agent.update({
    where: { uuid },
    data,
    select: {
      companyUuid: true,
      uuid: true,
      name: true,
      roles: true,
      permissions: true,
      persona: true,
      systemPrompt: true,
      ownerUuid: true,
      lastActiveAt: true,
      createdAt: true,
    },
  });
  if (tenant && (data.roles !== undefined || data.permissions !== undefined)) {
    publishAccountAccessChanged({ companyUuid: tenant, agentUuid: uuid });
  }
  return agent;
}

// Sync API key names when agent name changes
export async function syncApiKeyNames(agentUuid: string, name: string) {
  return prisma.apiKey.updateMany({
    where: { agentUuid, revokedAt: null },
    data: { name },
  });
}

/**
 * Company-scoped Agent deletion body for an existing transaction. Releases unfinished
 * assignments (including AgentInstance-pinned work), then deletes the Agent so its
 * API keys and instances cascade. Shared by workspace-local and Superadmin flows.
 * Phần thân xóa Agent theo công ty trong transaction có sẵn. Giải phóng công việc chưa
 * xong (kể cả gắn AgentInstance), rồi xóa Agent để API-key và instance cascade. Dùng
 * chung cho luồng workspace-local và Superadmin.
 * @param tx - Active transaction client. / Client transaction đang mở.
 * @param companyUuid - Target company UUID. / UUID công ty đích.
 * @param agentUuid - Agent UUID. / UUID Agent.
 * @param actorUuid - Actor identifier for release activities. / Định danh actor cho hoạt động giải phóng.
 * @param actorType - Activity actor type, default "user". / Loại actor cho activity, mặc định "user".
 * @returns Deleted row plus release handle, or null when not in company.
 *          Dòng đã xóa kèm handle giải phóng, hoặc null nếu không thuộc công ty.
 * @throws Propagates persistence errors so the caller's transaction rolls back.
 *         Ném lại lỗi lưu trữ để transaction của caller rollback.
 */
export async function deleteAgentInTransaction(
  tx: AgentTx,
  companyUuid: string,
  agentUuid: string,
  actorUuid: string,
  actorType = "user",
) {
  const agent = await tx.agent.findFirst({
    where: { uuid: agentUuid, companyUuid },
    select: { uuid: true },
  });
  if (!agent) return null;

  const release = actorType === "user"
    ? await releaseAgentAssignments(companyUuid, agent.uuid, actorUuid, tx)
    : await releaseAgentAssignments(companyUuid, agent.uuid, actorUuid, tx, actorType);
  const deleted = await tx.agent.delete({ where: { uuid: agent.uuid } });
  return { deleted, release };
}

/**
 * Publish post-commit side effects for a completed Agent deletion.
 * Phát các sự kiện sau commit cho một lần xóa Agent đã hoàn tất.
 * @param companyUuid - Company UUID. / UUID công ty.
 * @param agentUuid - Deleted Agent UUID. / UUID Agent đã xóa.
 * @param release - Assignment-release result with publish callback. / Kết quả giải phóng có callback publish.
 * @returns Nothing. / Không trả về giá trị.
 */
export function publishAgentDeletionEvents(
  companyUuid: string,
  agentUuid: string,
  release: { publish: () => void },
) {
  publishAccountAccessChanged({ companyUuid, agentUuid });
  release.publish();
}

/**
 * Delete a company-scoped Agent in one transaction, releasing unfinished assignments
 * and cascading API keys/instances. Returns null when the Agent is not in the company.
 * Xóa Agent theo công ty trong một transaction, giải phóng công việc chưa xong và
 * cascade API-key/instance. Trả null nếu Agent không thuộc công ty.
 * @param companyUuid - Target company UUID. / UUID công ty đích.
 * @param agentUuid - Agent UUID. / UUID Agent.
 * @param actorUuid - Actor UUID for release activities. / UUID actor cho hoạt động giải phóng.
 * @returns Deleted Agent row or null. / Dòng Agent đã xóa hoặc null.
 */
export async function deleteAgent(companyUuid: string, agentUuid: string, actorUuid: string) {
  const result = await prisma.$transaction((tx) =>
    deleteAgentInTransaction(tx, companyUuid, agentUuid, actorUuid),
  );

  if (!result) return null;
  publishAgentDeletionEvents(companyUuid, agentUuid, result.release);
  return result.deleted;
}

// List API Keys
export async function listApiKeys(companyUuid: string, skip: number, take: number, ownerUuid?: string) {
  const where = {
    companyUuid,
    revokedAt: null,
    ...(ownerUuid && { agent: { ownerUuid } }),
  };

  const [apiKeys, total] = await Promise.all([
    prisma.apiKey.findMany({
      where,
      skip,
      take,
      orderBy: { createdAt: "desc" },
      include: {
        agent: { select: { uuid: true, name: true, roles: true, permissions: true, persona: true } },
      },
    }),
    prisma.apiKey.count({ where }),
  ]);

  return { apiKeys, total };
}

/**
 * Create an API key using generateApiKey; raw key is returned only in this result.
 * Optionally runs inside the caller's transaction so company locks are preserved.
 * Tạo API-key bằng generateApiKey; khóa gốc chỉ trả về trong kết quả này.
 * Có thể chạy trong transaction của caller để giữ khóa công ty.
 * @param params - Company, Agent, optional name/expiry. / Công ty, Agent, tên/hạn tùy chọn.
 * @param tx - Optional interactive transaction client. / Client transaction tùy chọn.
 * @returns Safe key metadata plus plaintext `key`. / Metadata an toàn kèm `key` gốc.
 */
export async function createApiKey({
  companyUuid,
  agentUuid,
  name,
  expiresAt,
}: ApiKeyCreateParams, tx?: AgentTx) {
  const { key, hash, prefix } = generateApiKey();
  const db = tx ?? prisma;

  const apiKey = await db.apiKey.create({
    data: {
      companyUuid,
      agentUuid,
      keyHash: hash,
      keyPrefix: prefix,
      name,
      expiresAt,
    },
    select: {
      uuid: true,
      keyPrefix: true,
      name: true,
      expiresAt: true,
      createdAt: true,
    },
  });

  // Return plaintext key (only visible at creation time)
  return { ...apiKey, key };
}

// Get API Key details
export async function getApiKey(companyUuid: string, uuid: string, ownerUuid?: string) {
  return prisma.apiKey.findFirst({
    where: {
      uuid,
      companyUuid,
      ...(ownerUuid && { agent: { ownerUuid } }),
    },
    select: { uuid: true, agentUuid: true, revokedAt: true },
  });
}

/**
 * Revoke an API key by setting revokedAt. With a caller-managed transaction the
 * caller must publish the account-access change after commit.
 * Thu hồi API-key bằng cách đặt revokedAt. Khi dùng transaction của caller,
 * caller phải phát sự kiện thay đổi quyền truy cập sau khi commit.
 * @param uuid - API-key UUID. / UUID API-key.
 * @param tx - Optional interactive transaction client. / Client transaction tùy chọn.
 * @returns Updated key row. / Dòng khóa sau cập nhật.
 */
export async function revokeApiKey(uuid: string, tx?: AgentTx) {
  const db = tx ?? prisma;
  const key = await db.apiKey.update({
    where: { uuid },
    data: { revokedAt: new Date() },
  });
  if (!tx) {
    publishAccountAccessChanged({ companyUuid: key.companyUuid, keyUuid: key.uuid });
  }
  return key;
}

// Get Agents owned by user (for claim modal)
export async function getAgentsByOwner(companyUuid: string, ownerUuid: string) {
  return prisma.agent.findMany({
    where: { companyUuid, ownerUuid },
    select: {
      uuid: true,
      name: true,
      roles: true,
    },
    orderBy: { name: "asc" },
  });
}

// Get Agents by role (for assignment)
// Supports two role formats: "developer" and "developer_agent"
// ownerUuid: when provided, only returns Agents created by this user
export async function getAgentsByRole(companyUuid: string, role: string, ownerUuid?: string) {
  return prisma.agent.findMany({
    where: {
      companyUuid,
      ...(ownerUuid && { ownerUuid }),
      OR: [
        { roles: { has: role } },
        { roles: { has: `${role}_agent` } },
      ],
    },
    select: {
      uuid: true,
      name: true,
      roles: true,
      ownerUuid: true,
    },
    orderBy: { name: "asc" },
  });
}

// Get assignable agents (for assignment modals).
// Filters by *effective* permission (preset + custom), not by legacy
// `roles[]` preset name — so e.g. a custom agent that was granted
// `task:write` directly still shows up in the task picker.
// `ownerUuid` scopes to agents the caller created.
export async function getAssignableAgents(
  companyUuid: string,
  permission: Permission,
  ownerUuid?: string,
) {
  const agents = await prisma.agent.findMany({
    where: {
      companyUuid,
      ...(ownerUuid && { ownerUuid }),
    },
    select: {
      uuid: true,
      name: true,
      roles: true,
      permissions: true,
      ownerUuid: true,
    },
    orderBy: { name: "asc" },
  });

  return agents
    .filter((a) =>
      computeEffectivePermissions(a.roles, a.permissions).has(permission),
    )
    .map(({ uuid, name, roles, ownerUuid }) => ({
      uuid,
      name,
      roles,
      ownerUuid,
    }));
}

// Get active users in company (for new assignment, not historical attribution).
export async function getCompanyUsers(companyUuid: string) {
  return prisma.user.findMany({
    where: { companyUuid, status: "active", deletedAt: null },
    select: {
      uuid: true,
      name: true,
      email: true,
      avatarSeed: true,
    },
    orderBy: { name: "asc" },
  });
}
