// src/app/api/admin/companies/[uuid]/accounts/users/route.ts
// Superadmin-only human-account administration for one explicit company.
// GET lists accounts (kind/status filters, pagination); POST creates a local
// invited account or pre-provisions an OIDC placeholder. Credential-issuing
// POST responses are copy-only + single-use, so no-referrer applies.

import { NextRequest } from "next/server";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { paginated, success } from "@/lib/api-response";
import { requireSuperAdmin } from "@/lib/auth";
import { createAdminAccount, listAdminAccounts } from "@/services/admin-account.service";

type RouteContext = { params: Promise<{ uuid: string }> };

// GET /api/admin/companies/[uuid]/accounts/users
export const GET = withErrorHandler<{ uuid: string }>(
  requireSuperAdmin(async (request: NextRequest, context: RouteContext, auth) => {
    const { uuid } = await context.params;
    const query = new URL(request.url).searchParams;
    const page = Number(query.get("page") ?? 1);
    const pageSize = Number(query.get("pageSize") ?? 20);
    const input: Record<string, unknown> = {};
    const kind = query.get("kind");
    const status = query.get("status");
    if (kind !== null) input.kind = kind;
    if (status !== null) input.status = status;
    const { users, total } = await listAdminAccounts(auth, uuid, page, pageSize, input);
    const response = paginated(users, page, pageSize, total);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }),
);

// POST /api/admin/companies/[uuid]/accounts/users
export const POST = withErrorHandler<{ uuid: string }>(
  requireSuperAdmin(async (request: NextRequest, context: RouteContext, auth) => {
    const { uuid } = await context.params;
    const body = await parseBody<unknown>(request);
    const response = success(await createAdminAccount(auth, uuid, body));
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  }),
);