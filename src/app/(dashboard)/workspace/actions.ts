'use server';

import logger from '@/lib/logger';
import { getServerAuthContext } from '@/lib/auth-server';
import { listActivePixelWorkspaces } from '@/services/pixel-workspace.service';
import type { PixelWorkspaceSummary } from '@/services/pixel-workspace.service';

/**
 * Server action: fetch active workers across all accessible projects for the
 * global Pixel Workspace grid. Fails closed on auth or unexpected errors.
 * Server action: lấy worker đang hoạt động trên mọi dự án truy cập được cho
 * lưới Pixel Workspace toàn cục. Từ chối an toàn khi thiếu quyền hoặc lỗi.
 *
 * @returns {success:true, data} with PixelWorkspaceSummary[] on success, or
 * {success:false, error} with a generic message (no internal details leaked).
 * Trả về {success:true, data} với PixelWorkspaceSummary[] khi thành công, hoặc
 * {success:false, error} với thông báo chung (không lộ chi tiết nội bộ).
 */
export async function getActivePixelWorkspacesAction(): Promise<{
  success: boolean;
  data?: PixelWorkspaceSummary[];
  error?: string;
}> {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: 'Unauthorized' };
  }

  try {
    const summaries = await listActivePixelWorkspaces(auth);
    return { success: true, data: summaries };
  } catch (error) {
    logger.error({ err: error }, 'Failed to fetch active pixel workspaces');
    return {
      success: false,
      error: 'Failed to fetch active pixel workspaces',
    };
  }
}