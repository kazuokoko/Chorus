// src/app/api/admin/companies/[uuid]/accounts/users/[userUuid]/route.ts
// Superadmin-only single-account read/edit/tombstone-remove. Every mutation
// bumps sessionVersion and revokes outstanding credential links; removal
// keeps identity/history (email, synthetic subject) and clears identifiers.

import { NextRequest } from "next/server";
import { ApiError, parseBody, withErrorHandler } from "@/lib/api-handler";
import { success } from "@/lib/api-response";
import { requireSuperAdmin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  publicAdminAccount,
  removeAdminAccount,
  updateAdminAccount,
} from "@/services/admin-account.service";

type RouteContext = { params: Promise<{ uuid: string; userUuid: string }> };

// GET /api/admin/companies/[uuid]/accounts/users/[userUuid]
export const GET = withErrorHandler<{ uuid: string; userUuid: string }>(
  requireSuperAdmin(async (_request: NextRequest, context: RouteContext) => {
    const { uuid, userUuid } = await context.params;
    const user = await prisma.user.findFirst({
      where: { companyUuid: uuid, uuid: userUuid, deletedAt: null, status: { not: "deleted" } },
    });
    if (!user) throw new ApiError("NOT_FOUND", "Account not found", 404);
    const response = success(publicAdminAccount(user));
    response.headers.set("Cache-Control", "no-store");
    return response;
  }),
);

// PATCH /api/admin/companies/[uuid]/accounts/users/[userUuid]
export const PATCH = withErrorHandler<{ uuid: string; userUuid: string }>(
  requireSuperAdmin(async (request: NextRequest, context: RouteContext, auth) => {
    const { uuid, userUuid } = await context.params;
    const body = await parseBody<unknown>(request);
    const response = success(await updateAdminAccount(auth, uuid, userUuid, body));
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  }),
);

// DELETE /api/admin/companies/[uuid]/accounts/users/[userUuid]
export const DELETE = withErrorHandler<{ uuid: string; userUuid: string }>(
  requireSuperAdmin(async (_request: NextRequest, context: RouteContext, auth) => {
    const { uuid, userUuid } = await context.params;
    const response = success(await removeAdminAccount(auth, uuid, userUuid));
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  }),
);