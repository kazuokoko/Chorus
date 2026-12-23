// src/app/api/admin/companies/[uuid]/accounts/users/[userUuid]/credentials/route.ts
// Superadmin-only credential issuance. Purposes: invite, reset, and
// first-credential (BLOCKER-3: explicitly attach the first Chorus-local
// credential to an eligible active OIDC account when the company has local
// auth enabled). Invite/reset on accounts without a Chorus credential remain
// rejected. The returned link is copy-only, single-use and expiring, so
// responses carry no-store + no-referrer.

import { NextRequest } from "next/server";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { success } from "@/lib/api-response";
import { requireSuperAdmin } from "@/lib/auth";
import { issueAdminAccountCredential } from "@/services/admin-account.service";

type RouteContext = { params: Promise<{ uuid: string; userUuid: string }> };

// POST /api/admin/companies/[uuid]/accounts/users/[userUuid]/credentials
export const POST = withErrorHandler<{ uuid: string; userUuid: string }>(
  requireSuperAdmin(async (request: NextRequest, context: RouteContext, auth) => {
    const { uuid, userUuid } = await context.params;
    const body = await parseBody<unknown>(request);
    const response = success(await issueAdminAccountCredential(auth, uuid, userUuid, body));
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  }),
);