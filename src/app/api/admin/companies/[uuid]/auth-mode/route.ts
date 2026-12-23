// src/app/api/admin/companies/[uuid]/auth-mode/route.ts
// Superadmin-only independent local/OIDC authentication mode management.

import { NextRequest } from "next/server";
import { withErrorHandler, parseBody } from "@/lib/api-handler";
import { success } from "@/lib/api-response";
import { requireSuperAdmin } from "@/lib/auth";
import { getCompanyAuthMode, updateCompanyAuthMode } from "@/services/company.service";

type RouteContext = { params: Promise<{ uuid: string }> };

// GET /api/admin/companies/[uuid]/auth-mode
export const GET = withErrorHandler<{ uuid: string }>(
  requireSuperAdmin(async (_request: NextRequest, context: RouteContext, auth) => {
    const { uuid } = await context.params;
    const response = success(await getCompanyAuthMode(auth, uuid));
    response.headers.set("Cache-Control", "no-store");
    return response;
  }),
);

// PATCH /api/admin/companies/[uuid]/auth-mode
export const PATCH = withErrorHandler<{ uuid: string }>(
  requireSuperAdmin(async (request: NextRequest, context: RouteContext, auth) => {
    const { uuid } = await context.params;
    const body = await parseBody<unknown>(request);
    const response = success(await updateCompanyAuthMode(auth, uuid, body));
    response.headers.set("Cache-Control", "no-store");
    return response;
  }),
);
