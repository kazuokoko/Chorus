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
 */
export default function GlobalWorkspacePage() {
  return <GlobalWorkspaceView />;
}