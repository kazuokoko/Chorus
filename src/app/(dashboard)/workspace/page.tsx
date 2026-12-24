import { GlobalWorkspaceView } from "./global-workspace-view";

/**
 * Global Pixel Workspace page at /workspace.
 *
 * Server component that renders the read-only cross-project workspace grid.
 * No project-scoped access guard is needed: the dashboard layout already
 * gates the session, and the underlying server action fails closed when no
 * authenticated context exists.
 *
 * Trang Pixel Workspace toàn cục tại /workspace. Server component render lưới
 * workspace read-only xuyên dự án; không cần guard theo dự án vì layout
 * dashboard đã kiểm tra phiên, còn server action fail-closed khi chưa xác thực.
 * Outer gutter p-4 sm:p-6 keeps page content away from screen edges in every
 * state (loading / error / data), matching sibling dashboard pages.
 * Outer gutter p-4 sm:p-6 giữ nội dung trang không sát mép màn hình ở mọi
 * trạng thái (loading / error / data), đồng bộ với các trang dashboard khác.
 */
export default function GlobalWorkspacePage() {
  return (
    <div className="p-4 sm:p-6">
      <GlobalWorkspaceView />
    </div>
  );
}