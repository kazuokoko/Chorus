// Project sidebar navigation items shared by the dashboard shell layout.
// Extracted from layout.tsx so it can be unit-tested in isolation (Next.js
// restricts extra named exports from route files such as layouts).
import {
  LayoutDashboard,
  FileText,
  Tags,
  CheckSquare,
  Network,
  Activity,
  LayoutGrid,
  type LucideIcon,
} from "lucide-react";

/** A single sidebar navigation entry. */
export interface ProjectNavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

/** Translation function shape used by the sidebar (next-intl `t`). */
export type NavTranslator = (key: string) => string;

/**
 * Build the project sidebar navigation items for a project UUID.
 *
 * @param projectUuid - Project UUID.
 * @param t - Translator for the `nav` namespace.
 * @returns Ordered list of nav items including the Pixel Workspace page.
 */
export function getProjectNavItems(
  projectUuid: string,
  t: NavTranslator
): ProjectNavItem[] {
  return [
    {
      href: `/projects/${projectUuid}/dashboard`,
      label: t("nav.overview"),
      icon: LayoutDashboard,
    },
    // Ideas list page removed — idea browsing lives in the Dashboard (Overview).
    // The /ideas RESTful URLs are 308-redirected to the Dashboard in middleware.
    {
      href: `/projects/${projectUuid}/documents`,
      label: t("nav.documents"),
      icon: FileText,
    },
    {
      href: `/projects/${projectUuid}/proposals`,
      label: t("nav.proposals"),
      icon: Tags,
    },
    {
      href: `/projects/${projectUuid}/tasks`,
      label: t("nav.tasks"),
      icon: CheckSquare,
    },
    {
      href: `/projects/${projectUuid}/graph`,
      label: t("nav.graph"),
      icon: Network,
    },
    {
      href: `/projects/${projectUuid}/workspace`,
      label: t("nav.workspacePixel"),
      icon: LayoutGrid,
    },
    {
      href: `/projects/${projectUuid}/activity`,
      label: t("nav.activity"),
      icon: Activity,
    },
  ];
}