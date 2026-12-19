import {
  BookMarked,
  BookOpen,
  ClipboardList,
  Code,
  Database,
  FileCheck,
  FileCog,
  FileEdit,
  FileText,
  Layers,
  Layout,
  Map,
  Palette,
  ScrollText,
  Shield,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { resolveDocumentTypeIconName } from "@/lib/document-types";

const DOC_TYPE_ICONS: Record<string, LucideIcon> = {
  FileText,
  ClipboardList,
  FileEdit,
  FileCog,
  ScrollText,
  BookOpen,
  BookMarked,
  FileCheck,
  Palette,
  Layers,
  Code,
  Wrench,
  Shield,
  Database,
  Layout,
  Map,
};

/**
 * Resolve a stored document-type icon name to its Lucide component.
 * Trả về component icon Lucide theo tên đã lưu; tên lạ rơi về FileText.
 */
export function getDocTypeIcon(icon?: string | null): LucideIcon {
  const resolved = resolveDocumentTypeIconName(icon);
  return DOC_TYPE_ICONS[resolved] ?? FileText;
}

export function DocTypeIcon({
  icon,
  className,
}: {
  icon?: string | null;
  className?: string;
}) {
  const Icon = getDocTypeIcon(icon);
  return <Icon className={className} aria-hidden="true" />;
}
