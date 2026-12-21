/**
 * Superadmin-only, company-scoped API-key metadata/expiry edit and revocation routes.
 * Tuyến sửa metadata/thời hạn và thu hồi API-key theo công ty, chỉ dành cho Superadmin.
 */

import { requireSuperAdmin } from "@/lib/auth";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { success } from "@/lib/api-response";
import { revokeAdminApiKey, updateAdminApiKey } from "@/services/admin-agent.service";

type RouteContext = { uuid: string; keyUuid: string };

/**
 * Edit non-secret API-key metadata and expiration. / Sửa metadata không bí mật và thời hạn API-key.
 * @param request - JSON patch with optional name and expiresAt. / Body JSON tùy chọn name và expiresAt.
 * @param context - Route context with company and key UUIDs. / Context chứa UUID công ty và khóa.
 * @param auth - Superadmin auth context. / Ngữ cảnh Superadmin.
 * @returns Updated safe API-key DTO envelope with no-store. / Envelope DTO API-key an toàn có no-store.
 */
export const PATCH = withErrorHandler<RouteContext>(
  requireSuperAdmin(async (request, context, auth) => {
    const { uuid, keyUuid } = await context.params;
    const body = await parseBody<unknown>(request);
    const response = success(await updateAdminApiKey(auth, uuid, keyUuid, body));
    response.headers.set("Cache-Control", "no-store");
    return response;
  }),
);

/**
 * Revoke an API key immediately. / Thu hồi ngay API-key.
 * @param _request - Unused request. / Request không dùng.
 * @param context - Route context with company and key UUIDs. / Context chứa UUID công ty và khóa.
 * @param auth - Superadmin auth context. / Ngữ cảnh Superadmin.
 * @returns Revocation marker envelope with no-store. / Envelope kết quả thu hồi có no-store.
 */
export const DELETE = withErrorHandler<RouteContext>(
  requireSuperAdmin(async (_request, context, auth) => {
    const { uuid, keyUuid } = await context.params;
    const response = success(await revokeAdminApiKey(auth, uuid, keyUuid));
    response.headers.set("Cache-Control", "no-store");
    return response;
  }),
);
