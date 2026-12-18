// Built-in document type presentation fallback. Custom project types are
// resolved through src/lib/document-types.ts; this map remains the fixed
// built-in fallback used by legacy callers and unknown-type rendering.
import {
  BookMarked,
  BookOpen,
  ClipboardList,
  Code,
  FileCheck,
  FileCog,
  FileEdit,
  FileText,
  Layers,
  Layout,
  Map as MapIcon,
  Palette,
  ScrollText,
  Shield,
  Wrench,
  Database,
  type LucideIcon,
} from "lucide-react";
import {
  BUILT_IN_DOCUMENT_TYPE_META,
  BUILT_IN_DOCUMENT_TYPE_ORDER,
} from "@/lib/document-types";

const ICONS: Record<string, LucideIcon> = {
  ClipboardList,
  FileEdit,
  FileCog,
  ScrollText,
  BookOpen,
  BookMarked,
  FileCheck,
  Palette,
  FileText,
  Code,
  Layers,
  Wrench,
  Shield,
  Database,
  Layout,
  Map: MapIcon,
};

export const docTypeConfig: Record<string, { labelKey: string; color: string; icon: LucideIcon }> =
  Object.fromEntries(
    BUILT_IN_DOCUMENT_TYPE_ORDER.map((key) => {
      const meta = BUILT_IN_DOCUMENT_TYPE_META[key];
      return [
        key,
        {
          labelKey: meta.labelKey,
          color: meta.colorClass,
          icon: ICONS[meta.icon] ?? FileText,
        },
      ];
    }),
  );
