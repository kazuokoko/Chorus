// Global sidebar navigation items + global-page classification shared by the
// dashboard shell layout. Extracted from layout.tsx so it can be unit-tested
// in isolation (Next.js restricts extra named exports from route files such
// as layouts).
//
// Các mục điều hướng thanh bên toàn cục + phân loại trang toàn cục được chia
// sẻ với layout của dashboard. Tách từ layout.tsx để có thể kiểm thử đơn vị
// độc lập (Next.js hạn chế các export định danh bổ sung trong file route).
import { FolderKanban, LayoutGrid, type LucideIcon } from "lucide-react";

/** A single global sidebar navigation entry. */
export interface GlobalNavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

/** Translation function shape used by the sidebar (next-intl `t`). */
export type NavTranslator = (key: string) => string;

/**
 * Build the global (outside project context) sidebar navigation items.
 *
 * @param t - Translator for the `nav` namespace.
 * @returns Ordered list of global nav items including Pixel Workspace.
 */
export function getGlobalNavItems(t: NavTranslator): GlobalNavItem[] {
  return [
    {
      href: "/projects",
      label: t("nav.projects"),
      icon: FolderKanban,
    },
    {
      href: "/workspace",
      label: t("nav.workspacePixel"),
      icon: LayoutGrid,
    },
  ];
}

/**
 * Classify whether a pathname is a global page (rendered outside any project
 * context). Global pages include the projects list, settings, project groups
 * and the global Pixel Workspace grid at /workspace.
 *
 * @param pathname - Current pathname from the router.
 * @returns True when the page belongs to the global navigation branch.
 */
export function isGlobalPagePathname(pathname: string): boolean {
  return (
    pathname === "/projects" ||
    pathname === "/settings" ||
    pathname.startsWith("/settings/") ||
    pathname.startsWith("/project-groups") ||
    pathname === "/workspace" ||
    pathname.startsWith("/workspace/")
  );
}