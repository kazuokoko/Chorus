/**
 * Superadmin-only, company-scoped API-key list/issue REST routes.
 * Tuyến REST liệt kê/cấp API-key theo công ty, chỉ dành cho Superadmin.
 */

import { requireSuperAdmin } from "@/lib/auth";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { paginated, success } from "@/lib/api-response";
import { createAdminApiKey, listAdminApiKeys } from "@/services/admin-agent.service";

/**
 * List non-revoked company-scoped API keys without secret material.
 * Liệt kê API-key chưa thu hồi theo công ty, không lộ dữ liệu bí mật.
 * @param request - Request carrying pagination and optional agentUuid query.
 *                Request chứa phân trang và agentUuid tùy chọn.
 * @param context - Route context with target company UUID. / Context chứa UUID công ty đích.
 * @param auth - Superadmin auth context. / Ngữ cảnh Superadmin.
 * @returns Paginated safe API-key DTO envelope with no-store. / Envelope DTO API-key an toàn có no-store.
 */
export const GET = withErrorHandler<{ uuid: string }>(
  requireSuperAdmin(async (request, context, auth) => {
    const { uuid } = await context.params;
    const query = new URL(request.url).searchParams;
    const page = Number(query.get("page") ?? 1);
    const pageSize = Number(query.get("pageSize") ?? 20);
    const agentUuid = query.get("agentUuid")?.trim() || undefined;

    const { apiKeys, total } = await listAdminApiKeys(auth, uuid, page, pageSize, agentUuid);
    const response = paginated(apiKeys, page, pageSize, total);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }),
);

/**
 * Issue a new API key; raw key is returned exactly once and never stored in plaintext.
 * Cấp API-key mới; khóa gốc chỉ trả về một lần và không lưu dạng rõ.
 * @param request - JSON issue payload (agentUuid, optional name/expiresAt).
 *                Body JSON cấp khóa (agentUuid, name/expiresAt tùy chọn).
 * @param context - Route context with target company UUID. / Context chứa UUID công ty đích.
 * @param auth - Superadmin auth context. / Ngữ cảnh Superadmin.
 * @returns Safe key DTO plus one-time raw key with no-store/no-referrer.
 *          DTO khóa an toàn kèm khóa gốc dùng một lần với no-store/no-referrer.
 */
export const POST = withErrorHandler<{ uuid: string }>(
  requireSuperAdmin(async (request, context, auth) => {
    const { uuid } = await context.params;
    const body = await parseBody<unknown>(request);
    const response = success(await createAdminApiKey(auth, uuid, body));
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  }),
);
