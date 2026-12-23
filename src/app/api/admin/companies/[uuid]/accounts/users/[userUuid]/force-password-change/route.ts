// src/app/api/admin/companies/[uuid]/accounts/users/[userUuid]/force-password-change/route.ts
// Superadmin-only forced password rotation: marks the account's next login as
// rotation-required, bumps sessionVersion and revokes sessions/links. Only
// active users holding a Chorus password are eligible (409 otherwise).

import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { success } from "@/lib/api-response";
import { requireSuperAdmin } from "@/lib/auth";
import { forceAdminPasswordChange } from "@/services/admin-account.service";

type RouteContext = { params: Promise<{ uuid: string; userUuid: string }> };

// POST /api/admin/companies/[uuid]/accounts/users/[userUuid]/force-password-change
export const POST = withErrorHandler<{ uuid: string; userUuid: string }>(
  requireSuperAdmin(async (_request: NextRequest, context: RouteContext, auth) => {
    const { uuid, userUuid } = await context.params;
    const response = success(await forceAdminPasswordChange(auth, uuid, userUuid));
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  }),
);