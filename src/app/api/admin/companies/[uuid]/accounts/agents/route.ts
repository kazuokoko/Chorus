/**
 * Superadmin-only, company-scoped Agent list/create REST routes.
 * Tuyến REST liệt kê/tạo Agent theo công ty, chỉ dành cho Superadmin.
 */

import { requireSuperAdmin } from "@/lib/auth";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { paginated, success } from "@/lib/api-response";
import { createAdminAgent, listAdminAgents } from "@/services/admin-agent.service";

/**
 * List company-scoped Agents with bounded pagination. / Liệt kê Agent theo công ty có phân trang giới hạn.
 * @param request - Request carrying page/pageSize query params. / Request chứa query page/pageSize.
 * @param context - Route context with target company UUID. / Context route chứa UUID công ty đích.
 * @param auth - Superadmin auth context. / Ngữ cảnh Superadmin.
 * @returns Paginated safe Agent DTO envelope with no-store. / Envelope DTO Agent an toàn có no-store.
 */
export const GET = withErrorHandler<{ uuid: string }>(
  requireSuperAdmin(async (request, context, auth) => {
    const { uuid } = await context.params;
    const query = new URL(request.url).searchParams;
    const page = Number(query.get("page") ?? 1);
    const pageSize = Number(query.get("pageSize") ?? 20);

    const { agents, total } = await listAdminAgents(auth, uuid, page, pageSize);
    const response = paginated(agents, page, pageSize, total);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }),
);

/**
 * Create a company-scoped Agent. / Tạo Agent trong công ty đích.
 * @param request - JSON create payload. / Body JSON tạo Agent.
 * @param context - Route context with target company UUID. / Context route chứa UUID công ty đích.
 * @param auth - Superadmin auth context. / Ngữ cảnh Superadmin.
 * @returns Created safe Agent DTO envelope with no-store. / Envelope DTO Agent an toàn có no-store.
 */
export const POST = withErrorHandler<{ uuid: string }>(
  requireSuperAdmin(async (request, context, auth) => {
    const { uuid } = await context.params;
    const body = await parseBody<unknown>(request);
    const response = success(await createAdminAgent(auth, uuid, body));
    response.headers.set("Cache-Control", "no-store");
    return response;
  }),
);
