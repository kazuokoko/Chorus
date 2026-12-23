/**
 * Superadmin-only, company-scoped Agent detail/edit/delete REST routes.
 * Tuyến REST xem/sửa/xóa Agent theo công ty, chỉ dành cho Superadmin.
 */

import { requireSuperAdmin } from "@/lib/auth";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { success } from "@/lib/api-response";
import {
  deleteAdminAgent,
  getAdminAgent,
  updateAdminAgent,
} from "@/services/admin-agent.service";

type RouteContext = { uuid: string; agentUuid: string };

/**
 * Read one company-scoped Agent detail. / Đọc chi tiết một Agent trong công ty.
 * @param _request - Unused request. / Request không dùng.
 * @param context - Route context with company and Agent UUIDs. / Context chứa UUID công ty và Agent.
 * @param auth - Superadmin auth context. / Ngữ cảnh Superadmin.
 * @returns Safe Agent detail envelope with no-store. / Envelope chi tiết Agent an toàn có no-store.
 */
export const GET = withErrorHandler<RouteContext>(
  requireSuperAdmin(async (_request, context, auth) => {
    const { uuid, agentUuid } = await context.params;
    const response = success(await getAdminAgent(auth, uuid, agentUuid));
    response.headers.set("Cache-Control", "no-store");
    return response;
  }),
);

/**
 * Edit a company-scoped Agent. / Sửa Agent trong công ty đích.
 * @param request - JSON partial update payload. / Body JSON cập nhật một phần.
 * @param context - Route context with company and Agent UUIDs. / Context chứa UUID công ty và Agent.
 * @param auth - Superadmin auth context. / Ngữ cảnh Superadmin.
 * @returns Updated safe Agent DTO envelope with no-store. / Envelope DTO Agent an toàn có no-store.
 */
export const PATCH = withErrorHandler<RouteContext>(
  requireSuperAdmin(async (request, context, auth) => {
    const { uuid, agentUuid } = await context.params;
    const body = await parseBody<unknown>(request);
    const response = success(await updateAdminAgent(auth, uuid, agentUuid, body));
    response.headers.set("Cache-Control", "no-store");
    return response;
  }),
);

/**
 * Delete a company-scoped Agent through shared release/cascade semantics.
 * Xóa Agent trong công ty theo logic giải phóng/cascade dùng chung.
 * @param _request - Unused request. / Request không dùng.
 * @param context - Route context with company and Agent UUIDs. / Context chứa UUID công ty và Agent.
 * @param auth - Superadmin auth context. / Ngữ cảnh Superadmin.
 * @returns Deletion marker envelope with no-store. / Envelope kết quả xóa có no-store.
 */
export const DELETE = withErrorHandler<RouteContext>(
  requireSuperAdmin(async (_request, context, auth) => {
    const { uuid, agentUuid } = await context.params;
    const response = success(await deleteAdminAgent(auth, uuid, agentUuid));
    response.headers.set("Cache-Control", "no-store");
    return response;
  }),
);
