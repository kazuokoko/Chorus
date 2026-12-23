// src/app/api/admin/companies/[uuid]/route.ts
// Company Detail, Update, Delete API (Super Admin Only)

import { NextRequest } from "next/server";
import { withErrorHandler, parseBody } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { requireSuperAdmin } from "@/lib/auth";
import * as companyService from "@/services/company.service";
import { CompanyUpdateInput } from "@/types/admin";

type RouteContext = { params: Promise<{ uuid: string }> };

// GET /api/admin/companies/:uuid - Detail
export const GET = withErrorHandler<{ uuid: string }>(
  requireSuperAdmin(async (_request: NextRequest, context: RouteContext) => {
    const { uuid } = await context.params;

    const company = await companyService.getCompanyByUuid(uuid);

    if (!company) {
      return errors.notFound("Company");
    }

    return success({
      uuid: company.uuid,
      name: company.name,
      emailDomains: company.emailDomains,
      oidcIssuer: company.oidcIssuer,
      oidcClientId: company.oidcClientId,
      oidcEnabled: company.oidcEnabled,
      localAuthEnabled: company.localAuthEnabled,
      userCount: company._count.users,
      agentCount: company._count.agents,
      projectCount: company._count.projects,
      createdAt: company.createdAt.toISOString(),
      updatedAt: company.updatedAt.toISOString(),
    });
  })
);

// PATCH /api/admin/companies/:uuid - Update
export const PATCH = withErrorHandler<{ uuid: string }>(
  requireSuperAdmin(async (request: NextRequest, context: RouteContext) => {
    const { uuid } = await context.params;

    const company = await companyService.getCompanyByUuid(uuid);

    if (!company) {
      return errors.notFound("Company");
    }

    const body = await parseBody<Record<string, unknown>>(request);
    if (!body || typeof body !== "object") {
      return errors.badRequest("Invalid company update payload");
    }

    /**
     * B1 single-writer guard: the company profile endpoint accepts only the
     * workspace name. Every authentication-related field is rejected here so a
     * stale profile save can never mutate auth mode; authentication state is
     * written exclusively through PATCH /api/admin/companies/:uuid/auth-mode
     * (updateCompanyAuthMode), which audits the change and publishes the
     * account-access event.
     */
    const AUTH_FIELDS = ["localAuthEnabled", "oidcEnabled", "oidcIssuer", "oidcClientId", "emailDomains"] as const;
    const rejectedAuthFields = AUTH_FIELDS.filter((field) => field in body);
    if (rejectedAuthFields.length > 0) {
      return errors.badRequest(
        `Authentication mode cannot be changed through company editing; use the auth-mode endpoint (${rejectedAuthFields.join(", ")})`,
      );
    }

    // Validate name (name-only payload after the B1 auth-field rejection)
    // Xác thực tên (payload chỉ chứa tên sau khi chặn trường auth ở B1)
    const rawName = body.name;
    if (rawName !== undefined && (typeof rawName !== "string" || rawName.trim() === "")) {
      return errors.validationError({ name: "Name cannot be empty" });
    }

    // Build update data (name-only)
    // Dữ liệu cập nhật (chỉ tên)
    const updateData: CompanyUpdateInput = {};
    if (typeof rawName === "string") updateData.name = rawName.trim();

    const updated = await companyService.updateCompany(company.id, updateData);

    return success({
      uuid: updated.uuid,
      name: updated.name,
      emailDomains: updated.emailDomains,
      oidcIssuer: updated.oidcIssuer,
      oidcClientId: updated.oidcClientId,
      oidcEnabled: updated.oidcEnabled,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    });
  })
);

// DELETE /api/admin/companies/:uuid - Delete
export const DELETE = withErrorHandler<{ uuid: string }>(
  requireSuperAdmin(async (_request: NextRequest, context: RouteContext) => {
    const { uuid } = await context.params;

    const company = await companyService.getCompanyByUuid(uuid);

    if (!company) {
      return errors.notFound("Company");
    }

    await companyService.deleteCompany(company.id);

    return success({ deleted: true });
  })
);
