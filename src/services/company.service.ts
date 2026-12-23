// src/services/company.service.ts
// Company Service Layer (Super Admin Operations)
// UUID-Based Architecture: All operations use UUIDs

import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-handler";
import { publishAccountAccessChanged } from "@/lib/account-access-events";
import { writeCredentialAudit } from "@/services/credential-primitives";
import type { SuperAdminAuthContext } from "@/types/auth";
import type {
  CompanyAuthMode,
  CompanyAuthModeDto,
  CompanyCreateInput,
  CompanyUpdateInput,
} from "@/types/admin";

// ===== Pagination Params =====
export interface PaginationParams {
  skip: number;
  take: number;
}

// ===== List =====
export async function listCompanies({ skip, take }: PaginationParams) {
  const [companies, total] = await Promise.all([
    prisma.company.findMany({
      skip,
      take,
      orderBy: { createdAt: "desc" },
      select: {
        uuid: true,
        name: true,
        emailDomains: true,
        oidcEnabled: true,
        localAuthEnabled: true,
        createdAt: true,
        updatedAt: true,
        _count: {
          select: {
            users: true,
            agents: true,
          },
        },
      },
    }),
    prisma.company.count(),
  ]);

  return { companies, total };
}

// ===== Get Details (by UUID) =====
export async function getCompanyByUuid(uuid: string) {
  return prisma.company.findFirst({
    where: { uuid },
    select: {
      id: true,
      uuid: true,
      name: true,
      emailDomains: true,
      oidcIssuer: true,
      oidcClientId: true,
      oidcEnabled: true,
      localAuthEnabled: true,
      createdAt: true,
      updatedAt: true,
      _count: {
        select: {
          users: true,
          agents: true,
          projects: true,
        },
      },
    },
  });
}

// ===== Find Company by Email Domain =====
export async function getCompanyByEmailDomain(email: string) {
  // Extract email domain
  const domain = email.split("@")[1]?.toLowerCase();
  if (!domain) {
    return null;
  }

  // Find Company containing this domain
  return prisma.company.findFirst({
    where: {
      emailDomains: {
        has: domain,
      },
      oidcEnabled: true,
    },
    select: {
      uuid: true,
      name: true,
      oidcIssuer: true,
      oidcClientId: true,
    },
  });
}

// ===== Create =====
export async function createCompany(data: CompanyCreateInput) {
  // Process email domains (lowercase)
  const emailDomains = (data.emailDomains || []).map((d) => d.toLowerCase());

  // Determine if OIDC is enabled (requires issuer and clientId)
  const oidcEnabled = !!(data.oidcIssuer && data.oidcClientId);

  return prisma.company.create({
    data: {
      name: data.name,
      emailDomains,
      oidcIssuer: data.oidcIssuer || null,
      oidcClientId: data.oidcClientId || null,
      oidcEnabled,
    },
    select: {
      uuid: true,
      name: true,
      emailDomains: true,
      oidcIssuer: true,
      oidcClientId: true,
      oidcEnabled: true,
      localAuthEnabled: true,
      createdAt: true,
      updatedAt: true,
    },
  });
}

// ===== Update =====
/**
 * Update the workspace profile. Name-only surface (B1 fix): authentication
 * fields (localAuthEnabled, oidcEnabled, oidcIssuer, oidcClientId,
 * emailDomains) are rejected regardless of the current auth mode. Auth state
 * has a single writer: updateCompanyAuthMode, which audits the change and
 * publishes the account-access event after commit.
 *
 * @param id - Company row id.
 * @param data - Profile update input; only `name` is honored.
 * @returns Updated company row (public fields).
 * @throws ApiError BAD_REQUEST 400 when any auth field is present.
 * @throws ApiError NOT_FOUND 404 when the company does not exist.
 */
export async function updateCompany(id: number, data: CompanyUpdateInput) {
  const AUTH_FIELDS = ["localAuthEnabled", "oidcEnabled", "oidcIssuer", "oidcClientId", "emailDomains"] as const;
  if (AUTH_FIELDS.some((field) => field in data)) {
    throw new ApiError(
      "BAD_REQUEST",
      "Authentication mode cannot be changed through company editing; use updateCompanyAuthMode",
      400,
    );
  }
  const updateData: CompanyUpdateInput = { ...data };
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "uuid" FROM "Company" WHERE "id" = ${id} FOR UPDATE`;
    const company = await tx.company.findUnique({ where: { id } });
    if (!company) throw new ApiError("NOT_FOUND", "Company not found", 404);
    return tx.company.update({
      where: { id }, data: updateData,
      select: {
        uuid: true, name: true, emailDomains: true, oidcIssuer: true,
        oidcClientId: true, oidcEnabled: true, localAuthEnabled: true,
        createdAt: true, updatedAt: true,
      },
    });
  });
}

// ===== Delete =====
export async function deleteCompany(id: number) {
  // Note: this will delete the Company and all associated data
  // Since relationMode = "prisma" is used, cascade deletes must be handled manually
  return prisma.$transaction(async (tx) => {
    // Serialize deletion with tenant-local account lifecycle operations.
    await tx.$queryRaw`SELECT "uuid" FROM "Company" WHERE "id" = ${id} FOR UPDATE`;
    // Get company info
    const company = await tx.company.findUnique({
      where: { id },
      select: { uuid: true },
    });

    if (!company) {
      throw new Error("Company not found");
    }

    // Delete associated data (in dependency order) - use companyUuid
    const companyUuid = company.uuid;
    await tx.activity.deleteMany({ where: { companyUuid } });
    await tx.comment.deleteMany({ where: { companyUuid } });
    await tx.proposal.deleteMany({ where: { companyUuid } });
    await tx.task.deleteMany({ where: { companyUuid } });
    await tx.document.deleteMany({ where: { companyUuid } });
    // IdeaLineage is Restrict: detach every parent link first, or Prisma raises P2014
    await tx.idea.updateMany({
      where: { companyUuid, parentUuid: { not: null } },
      data: { parentUuid: null },
    });
    await tx.idea.deleteMany({ where: { companyUuid } });
    await tx.project.deleteMany({ where: { companyUuid } });
    await tx.apiKey.deleteMany({ where: { companyUuid } });
    await tx.agent.deleteMany({ where: { companyUuid } });
    await tx.userCredentialToken.deleteMany({ where: { companyUuid } });
    await tx.localUserAudit.deleteMany({ where: { companyUuid } });
    await tx.user.deleteMany({ where: { companyUuid } });

    // Finally delete the Company
    return tx.company.delete({ where: { id } });
  });
}

// ===== Statistics =====
export async function getCompanyStats() {
  const [totalCompanies, totalUsers, totalAgents] = await Promise.all([
    prisma.company.count(),
    prisma.user.count(),
    prisma.agent.count(),
  ]);

  return { totalCompanies, totalUsers, totalAgents };
}

// ===== Find All Candidate Companies for an Email (domain ∪ existing User.email) =====
export async function getCandidateCompaniesForEmail(
  email: string
): Promise<
  Array<{
    uuid: string;
    name: string;
    oidcIssuer: string;
    oidcClientId: string;
  }>
> {
  const normalized = email.trim().toLowerCase();
  const domain = normalized.split("@")[1];
  if (!domain) {
    return [];
  }

  const oidcReady = {
    oidcEnabled: true,
    oidcIssuer: { not: null },
    oidcClientId: { not: null },
  } as const;

  const [domainMatches, users] = await Promise.all([
    prisma.company.findMany({
      where: {
        emailDomains: { has: domain },
        ...oidcReady,
      },
      select: {
        uuid: true,
        name: true,
        oidcIssuer: true,
        oidcClientId: true,
      },
    }),
    prisma.user.findMany({
      where: { email: normalized },
      select: { companyUuid: true },
    }),
  ]);

  const userCompanyUuids = Array.from(
    new Set(users.map((u) => u.companyUuid))
  );

  const userCompanyMatches = userCompanyUuids.length
    ? await prisma.company.findMany({
        where: {
          uuid: { in: userCompanyUuids },
          ...oidcReady,
        },
        select: {
          uuid: true,
          name: true,
          oidcIssuer: true,
          oidcClientId: true,
        },
      })
    : [];

  const merged = new Map<
    string,
    { uuid: string; name: string; oidcIssuer: string; oidcClientId: string }
  >();
  for (const c of [...domainMatches, ...userCompanyMatches]) {
    if (!c.oidcIssuer || !c.oidcClientId) continue;
    if (!merged.has(c.uuid)) {
      merged.set(c.uuid, {
        uuid: c.uuid,
        name: c.name,
        oidcIssuer: c.oidcIssuer,
        oidcClientId: c.oidcClientId,
      });
    }
  }

  return Array.from(merged.values()).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
}

// ===== Find Company by Email Domain (without oidcEnabled restriction) =====
export async function getCompanyByEmailDomainAny(email: string) {
  const domain = email.split("@")[1]?.toLowerCase();
  if (!domain) {
    return null;
  }

  return prisma.company.findFirst({
    where: {
      emailDomains: {
        has: domain,
      },
    },
    select: {
      id: true,
      uuid: true,
      name: true,
      oidcIssuer: true,
      oidcClientId: true,
      oidcEnabled: true,
      localAuthEnabled: true,
    },
  });
}

// ===== Superadmin Company Auth-Mode Management =====

export function deriveCompanyAuthMode(company: {
  localAuthEnabled: boolean;
  oidcEnabled: boolean;
}): CompanyAuthMode {
  if (company.localAuthEnabled && company.oidcEnabled) return "mixed";
  if (company.localAuthEnabled) return "local_only";
  if (company.oidcEnabled) return "oidc_only";
  return "none";
}

const companyAuthModeSelect = {
  uuid: true,
  name: true,
  localAuthEnabled: true,
  oidcEnabled: true,
  oidcIssuer: true,
  oidcClientId: true,
  emailDomains: true,
  updatedAt: true,
} as const;

function toCompanyAuthModeDto(company: {
  uuid: string;
  name: string;
  localAuthEnabled: boolean;
  oidcEnabled: boolean;
  oidcIssuer: string | null;
  oidcClientId: string | null;
  emailDomains: string[];
  updatedAt: Date;
}): CompanyAuthModeDto {
  return {
    companyUuid: company.uuid,
    companyName: company.name,
    authMode: deriveCompanyAuthMode(company),
    localAuthEnabled: company.localAuthEnabled,
    oidcEnabled: company.oidcEnabled,
    oidcIssuer: company.oidcIssuer,
    oidcClientId: company.oidcClientId,
    emailDomains: company.emailDomains,
    updatedAt: company.updatedAt.toISOString(),
  };
}

const updateCompanyAuthModeSchema = z
  .object({
    localAuthEnabled: z.boolean().optional(),
    oidcEnabled: z.boolean().optional(),
    oidcIssuer: z.string().max(2048).nullable().optional(),
    oidcClientId: z.string().max(512).nullable().optional(),
    emailDomains: z.array(z.string().max(253)).max(100).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, {
    message: "At least one authentication field must be provided",
  });

function normalizeOidcIssuer(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ApiError("BAD_REQUEST", "OIDC issuer must be a valid HTTP(S) URL", 400);
  }
  if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || parsed.username || parsed.password) {
    throw new ApiError("BAD_REQUEST", "OIDC issuer must be a valid HTTP(S) URL", 400);
  }
  return trimmed;
}

function normalizeOidcClientId(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function normalizeEmailDomains(domains: string[] | undefined): string[] | undefined {
  if (domains === undefined) return undefined;
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const raw of domains) {
    const domain = raw.trim().toLowerCase();
    if (!domain || /\s|@/.test(domain)) {
      throw new ApiError("BAD_REQUEST", "Invalid email domain", 400);
    }
    if (!seen.has(domain)) {
      seen.add(domain);
      normalized.push(domain);
    }
  }
  return normalized;
}

function requireSuperAdminContext(auth: SuperAdminAuthContext) {
  if (!auth || auth.type !== "super_admin") {
    throw new ApiError("FORBIDDEN", "Super Admin required", 403);
  }
}

export async function getCompanyAuthMode(
  auth: SuperAdminAuthContext,
  companyUuid: string,
): Promise<CompanyAuthModeDto> {
  requireSuperAdminContext(auth);
  const company = await prisma.company.findUnique({
    where: { uuid: companyUuid },
    select: companyAuthModeSelect,
  });
  if (!company) {
    throw new ApiError("NOT_FOUND", "Company not found", 404);
  }
  return toCompanyAuthModeDto(company);
}

// Explicit Superadmin mutation for independent localAuthEnabled / oidcEnabled toggles.
// Disabling a mode blocks that authentication path without deleting identities,
// credentials, or tokens.
export async function updateCompanyAuthMode(
  auth: SuperAdminAuthContext,
  companyUuid: string,
  input: unknown,
): Promise<CompanyAuthModeDto> {
  requireSuperAdminContext(auth);
  const parsed = updateCompanyAuthModeSchema.safeParse(input);
  if (!parsed.success) {
    throw new ApiError("BAD_REQUEST", "Invalid authentication mode input", 400);
  }

  const nextIssuerInput = normalizeOidcIssuer(parsed.data.oidcIssuer);
  const nextClientIdInput = normalizeOidcClientId(parsed.data.oidcClientId);
  const nextEmailDomainsInput = normalizeEmailDomains(parsed.data.emailDomains);

  const { dto, accessStateChanged } = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "uuid" FROM "Company" WHERE "uuid" = ${companyUuid} FOR UPDATE`;
    const current = await tx.company.findUnique({
      where: { uuid: companyUuid },
      select: companyAuthModeSelect,
    });
    if (!current) {
      throw new ApiError("NOT_FOUND", "Company not found", 404);
    }

    const nextLocalAuthEnabled = parsed.data.localAuthEnabled ?? current.localAuthEnabled;
    const nextOidcEnabled = parsed.data.oidcEnabled ?? current.oidcEnabled;
    const nextOidcIssuer = nextIssuerInput === undefined ? current.oidcIssuer : nextIssuerInput;
    const nextOidcClientId = nextClientIdInput === undefined ? current.oidcClientId : nextClientIdInput;

    if (nextOidcEnabled && (!nextOidcIssuer || !nextOidcClientId)) {
      throw new ApiError(
        "BAD_REQUEST",
        "OIDC issuer and client ID are required when OIDC is enabled",
        400,
      );
    }

    const updated = await tx.company.update({
      where: { uuid: companyUuid },
      data: {
        ...(parsed.data.localAuthEnabled !== undefined ? { localAuthEnabled: nextLocalAuthEnabled } : {}),
        ...(parsed.data.oidcEnabled !== undefined ? { oidcEnabled: nextOidcEnabled } : {}),
        ...(nextIssuerInput !== undefined ? { oidcIssuer: nextIssuerInput } : {}),
        ...(nextClientIdInput !== undefined ? { oidcClientId: nextClientIdInput } : {}),
        ...(nextEmailDomainsInput !== undefined ? { emailDomains: nextEmailDomainsInput } : {}),
      },
      select: companyAuthModeSelect,
    });

    await writeCredentialAudit(
      tx,
      companyUuid,
      "super_admin",
      auth.email,
      companyUuid,
      "company_auth_mode_updated",
    );

    const changed =
      current.localAuthEnabled !== updated.localAuthEnabled ||
      current.oidcEnabled !== updated.oidcEnabled ||
      current.oidcIssuer !== updated.oidcIssuer;

    return { dto: toCompanyAuthModeDto(updated), accessStateChanged: changed };
  });

  if (accessStateChanged) {
    publishAccountAccessChanged({ companyUuid });
  }

  return dto;
}
