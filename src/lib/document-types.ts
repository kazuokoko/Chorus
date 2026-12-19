// Shared document-type catalog contract and presentation helpers.
//
// Built-in types are fixed system types defined in code. Workspace-scoped custom
// types are stored in ProjectDocumentType and loaded once per request; this
// module is client-safe (no Prisma/server imports) so both server components
// and client dialogs/panels resolve the exact same presentation metadata.

/** Canonical regex for custom document type keys (trimmed + lowercased). */
export const DOCUMENT_TYPE_KEY_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
export const DOCUMENT_TYPE_KEY_MAX_LENGTH = 32;

/** Reserved keys that cannot be created as custom rows (built-ins + report). */
export const RESERVED_DOCUMENT_TYPE_KEYS = [
  "adr",
  "design",
  "guide",
  "note",
  "other",
  "prd",
  "report",
  "spec",
  "tech_design",
] as const;

export const RESERVED_DOCUMENT_TYPE_KEY_SET = new Set<string>(RESERVED_DOCUMENT_TYPE_KEYS);

/** Built-in display order — kept stable across pages, filters, and selectors. */
export const BUILT_IN_DOCUMENT_TYPE_ORDER = [
  "prd",
  "spec",
  "tech_design",
  "adr",
  "guide",
  "design",
  "note",
  "report",
  "other",
] as const;

export type BuiltInDocumentTypeKey = (typeof BUILT_IN_DOCUMENT_TYPE_ORDER)[number];

/**
 * Built-in types a human or agent may choose for ordinary authorship. `report`
 * remains system-authored and is therefore filterable/displayable but never a
 * manual creation choice.
 */
export const MANUAL_BUILT_IN_DOCUMENT_TYPE_ORDER = [
  "prd",
  "spec",
  "tech_design",
  "adr",
  "guide",
  "design",
  "note",
  "other",
] as const satisfies readonly BuiltInDocumentTypeKey[];

/** Built-in presentation metadata mirrored by doc-type-config.ts. */
export const BUILT_IN_DOCUMENT_TYPE_META: Record<
  BuiltInDocumentTypeKey,
  { labelKey: string; colorClass: string; icon: string }
> = {
  prd: {
    labelKey: "documents.typePrd",
    colorClass: "bg-[#E3F2FD] text-[#1976D2] dark:bg-[#13253a] dark:text-[#5AA9F0]",
    icon: "ClipboardList",
  },
  spec: {
    labelKey: "documents.typeSpec",
    colorClass: "bg-[#E8F5E9] text-[#5A9E6F] dark:bg-[#14281a] dark:text-[#6FD19A]",
    icon: "FileEdit",
  },
  tech_design: {
    labelKey: "documents.typeTechDesign",
    colorClass: "bg-[#EDE7F6] text-[#6A4FB6] dark:bg-[#221833] dark:text-[#A99FF0]",
    icon: "FileCog",
  },
  adr: {
    labelKey: "documents.typeAdr",
    colorClass: "bg-[#FCE4EC] text-[#AD1457] dark:bg-[#331620] dark:text-[#F48FB1]",
    icon: "ScrollText",
  },
  guide: {
    labelKey: "documents.typeGuide",
    colorClass: "bg-[#E0F2F1] text-[#00796B] dark:bg-[#12292a] dark:text-[#4FD1C0]",
    icon: "BookOpen",
  },
  design: {
    labelKey: "documents.typeDesign",
    colorClass: "bg-[#F3E5F5] text-[#7B1FA2] dark:bg-[#281630] dark:text-[#C98FE0]",
    icon: "Palette",
  },
  note: {
    labelKey: "documents.typeNote",
    colorClass: "bg-[#FFF3E0] text-[#E65100] dark:bg-[#3a2a12] dark:text-[#F0A050]",
    icon: "BookOpen",
  },
  report: {
    labelKey: "documents.typeReport",
    colorClass: "bg-[#FFF8E1] text-[#9A6B00] dark:bg-[#332a12] dark:text-[#E0B44E]",
    icon: "FileText",
  },
  other: {
    labelKey: "documents.typeOther",
    colorClass: "bg-[#F5F5F5] text-[#6B6B6B] dark:bg-[#1e1e20] dark:text-[#aba29a]",
    icon: "FileText",
  },
};

/** Deterministic fallback presentation for unknown / deleted custom keys. */
export const DOCUMENT_TYPE_FALLBACK = {
  labelKey: "documents.typeOther",
  colorClass: BUILT_IN_DOCUMENT_TYPE_META.other.colorClass,
  icon: "FileText",
} as const;

/**
 * Preset presentation colors for custom types. Presets pair light + dark
 * Tailwind classes so custom badges/pills stay theme-safe.
 */
export const DOCUMENT_TYPE_COLOR_PRESETS = {
  blue: {
    labelKey: "projectSettings.documentTypes.colors.blue",
    hex: "#1976D2",
    swatchClass: "bg-[#1976D2] dark:bg-[#5AA9F0]",
    colorClass: "bg-[#E3F2FD] text-[#1976D2] dark:bg-[#13253a] dark:text-[#5AA9F0]",
  },
  green: {
    labelKey: "projectSettings.documentTypes.colors.green",
    hex: "#5A9E6F",
    swatchClass: "bg-[#5A9E6F] dark:bg-[#6FD19A]",
    colorClass: "bg-[#E8F5E9] text-[#5A9E6F] dark:bg-[#14281a] dark:text-[#6FD19A]",
  },
  purple: {
    labelKey: "projectSettings.documentTypes.colors.purple",
    hex: "#6A4FB6",
    swatchClass: "bg-[#6A4FB6] dark:bg-[#A99FF0]",
    colorClass: "bg-[#EDE7F6] text-[#6A4FB6] dark:bg-[#221833] dark:text-[#A99FF0]",
  },
  pink: {
    labelKey: "projectSettings.documentTypes.colors.pink",
    hex: "#AD1457",
    swatchClass: "bg-[#AD1457] dark:bg-[#F48FB1]",
    colorClass: "bg-[#FCE4EC] text-[#AD1457] dark:bg-[#331620] dark:text-[#F48FB1]",
  },
  teal: {
    labelKey: "projectSettings.documentTypes.colors.teal",
    hex: "#00796B",
    swatchClass: "bg-[#00796B] dark:bg-[#4FD1C0]",
    colorClass: "bg-[#E0F2F1] text-[#00796B] dark:bg-[#12292a] dark:text-[#4FD1C0]",
  },
  orange: {
    labelKey: "projectSettings.documentTypes.colors.orange",
    hex: "#E65100",
    swatchClass: "bg-[#E65100] dark:bg-[#F0A050]",
    colorClass: "bg-[#FFF3E0] text-[#E65100] dark:bg-[#3a2a12] dark:text-[#F0A050]",
  },
  amber: {
    labelKey: "projectSettings.documentTypes.colors.amber",
    hex: "#9A6B00",
    swatchClass: "bg-[#9A6B00] dark:bg-[#E0B44E]",
    colorClass: "bg-[#FFF8E1] text-[#9A6B00] dark:bg-[#332a12] dark:text-[#E0B44E]",
  },
  gray: {
    labelKey: "projectSettings.documentTypes.colors.gray",
    hex: "#6B6B6B",
    swatchClass: "bg-[#6B6B6B] dark:bg-[#aba29a]",
    colorClass: "bg-[#F5F5F5] text-[#6B6B6B] dark:bg-[#1e1e20] dark:text-[#aba29a]",
  },
} as const;

export type DocumentTypeColorPreset = keyof typeof DOCUMENT_TYPE_COLOR_PRESETS;

export const DOCUMENT_TYPE_COLOR_PRESET_KEYS = Object.keys(
  DOCUMENT_TYPE_COLOR_PRESETS,
) as DocumentTypeColorPreset[];

/** Icon names the settings UI offers; rendering falls back to file-text. */
export const DOCUMENT_TYPE_ICON_OPTIONS = [
  "FileText",
  "ClipboardList",
  "FileEdit",
  "FileCog",
  "ScrollText",
  "BookOpen",
  "BookMarked",
  "FileCheck",
  "Palette",
  "Layers",
  "Code",
  "Wrench",
  "Shield",
  "Database",
  "Layout",
  "Map",
] as const;

export type DocumentTypeIconName = (typeof DOCUMENT_TYPE_ICON_OPTIONS)[number];

/**
 * Custom type row as returned by the document-types service/REST API.
 * `purpose` is the canonical field name; `description` is accepted as a
 * backwards-compatible alias when normalizing external payloads.
 */
export interface ProjectDocumentType {
  uuid?: string;
  key: string;
  label: string;
  purpose: string;
  color?: string | null;
  icon?: string | null;
  sortOrder: number;
  enabled: boolean;
  builtIn?: boolean;
  usageCount?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface DocumentTypePresentation {
  key: string;
  labelKey?: string;
  label?: string;
  purpose?: string;
  colorClass: string;
  icon: string;
  builtIn: boolean;
  enabled: boolean;
  sortOrder: number;
  fallback: boolean;
  usageCount?: number;
}

export interface DocumentTypeCatalogEntry extends DocumentTypePresentation {
  custom?: ProjectDocumentType;
}

export type DocumentTypeKeyValidationError =
  | "empty"
  | "format"
  | "reserved"
  | "duplicate";

export interface DocumentTypeKeyValidation {
  valid: boolean;
  normalized: string;
  error: DocumentTypeKeyValidationError | null;
}

/** Normalize input per the canonical contract (trim + lowercase). */
export function normalizeDocumentTypeKey(input: string): string {
  return input.trim().toLowerCase();
}

/**
 * Validate a custom document type key: trim/lowercase, regex, length,
 * reserved built-in/report set, and uniqueness against existing custom keys.
 */
export function validateDocumentTypeKey(
  input: string,
  existingKeys: Iterable<string> = [],
): DocumentTypeKeyValidation {
  const normalized = normalizeDocumentTypeKey(input);
  if (!normalized) return { valid: false, normalized, error: "empty" };
  if (RESERVED_DOCUMENT_TYPE_KEY_SET.has(normalized)) {
    return { valid: false, normalized, error: "reserved" };
  }
  if (!DOCUMENT_TYPE_KEY_PATTERN.test(normalized)) {
    return { valid: false, normalized, error: "format" };
  }
  for (const key of existingKeys) {
    if (normalizeDocumentTypeKey(key) === normalized) {
      return { valid: false, normalized, error: "duplicate" };
    }
  }
  return { valid: true, normalized, error: null };
}

/**
 * Resolve a stored/preset color (hex like "#1976D2" or a legacy preset key)
 * into a theme-safe badge class. Unknown values fall back deterministically.
 */
export function resolveDocumentTypeColorClass(color?: string | null): string {
  if (!color) return DOCUMENT_TYPE_FALLBACK.colorClass;
  const normalized = color.trim().toLowerCase();
  if (normalized in DOCUMENT_TYPE_COLOR_PRESETS) {
    return DOCUMENT_TYPE_COLOR_PRESETS[
      normalized as DocumentTypeColorPreset
    ].colorClass;
  }
  const matchesHex = DOCUMENT_TYPE_COLOR_PRESET_KEYS.find(
    (preset) => DOCUMENT_TYPE_COLOR_PRESETS[preset].hex.toLowerCase() === normalized,
  );
  if (matchesHex) {
    return DOCUMENT_TYPE_COLOR_PRESETS[matchesHex].colorClass;
  }
  return DOCUMENT_TYPE_FALLBACK.colorClass;
}

/** Resolve a stored color to a preset key/hex safe for persistence. */
export function normalizeDocumentTypeColor(color?: string | null): string | null {
  if (!color) return null;
  const normalized = color.trim();
  if (!normalized) return null;
  const lower = normalized.toLowerCase();
  if (lower in DOCUMENT_TYPE_COLOR_PRESETS) {
    return DOCUMENT_TYPE_COLOR_PRESETS[lower as DocumentTypeColorPreset].hex;
  }
  const matchesHex = DOCUMENT_TYPE_COLOR_PRESET_KEYS.find(
    (preset) => DOCUMENT_TYPE_COLOR_PRESETS[preset].hex.toLowerCase() === lower,
  );
  return matchesHex ? DOCUMENT_TYPE_COLOR_PRESETS[matchesHex].hex : null;
}

/**
 * Resolve a stored icon name ("ClipboardList" or legacy "clipboard-list") to a
 * safe known icon identifier; unknown values fall back to FileText.
 */
export function resolveDocumentTypeIconName(icon?: string | null): string {
  if (!icon) return DOCUMENT_TYPE_FALLBACK.icon;
  const compact = icon.trim().toLowerCase().replace(/[-_\s]/g, "");
  const match = (DOCUMENT_TYPE_ICON_OPTIONS as readonly string[]).find(
    (option) => option.toLowerCase() === compact,
  );
  return match ?? DOCUMENT_TYPE_FALLBACK.icon;
}

/** Deterministic default presentation for unknown/deleted document types. */
export function getFallbackDocumentTypePresentation(
  key: string,
): DocumentTypePresentation {
  return {
    key,
    labelKey: DOCUMENT_TYPE_FALLBACK.labelKey,
    colorClass: DOCUMENT_TYPE_FALLBACK.colorClass,
    icon: DOCUMENT_TYPE_FALLBACK.icon,
    builtIn: false,
    enabled: false,
    sortOrder: Number.MAX_SAFE_INTEGER,
    fallback: true,
  };
}

function customToPresentation(custom: ProjectDocumentType): DocumentTypePresentation {
  return {
    key: custom.key,
    label: custom.label,
    purpose: custom.purpose,
    colorClass: resolveDocumentTypeColorClass(custom.color),
    icon: resolveDocumentTypeIconName(custom.icon),
    builtIn: false,
    enabled: custom.enabled,
    sortOrder: custom.sortOrder,
    fallback: false,
    usageCount: custom.usageCount,
  };
}

function builtInToPresentation(key: BuiltInDocumentTypeKey): DocumentTypePresentation {
  const meta = BUILT_IN_DOCUMENT_TYPE_META[key];
  return {
    key,
    labelKey: meta.labelKey,
    colorClass: meta.colorClass,
    icon: meta.icon,
    builtIn: true,
    enabled: true,
    sortOrder: BUILT_IN_DOCUMENT_TYPE_ORDER.indexOf(key),
    fallback: false,
  };
}

/** Built-in presentations in their fixed canonical order. */
export function getBuiltInDocumentTypePresentations(): DocumentTypePresentation[] {
  return BUILT_IN_DOCUMENT_TYPE_ORDER.map((key) => builtInToPresentation(key));
}

/** Sort custom types by sortOrder then key (deterministic). */
export function sortCustomDocumentTypes<T extends { key: string; sortOrder: number }>(
  types: readonly T[],
): T[] {
  return [...types].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.key.localeCompare(b.key);
  });
}

/**
 * Full catalog: built-ins in fixed order followed by custom rows (enabled and
 * disabled) ordered by sortOrder then key. Disabled rows stay resolvable so
 * existing documents keep rendering after a type is disabled.
 */
export function buildDocumentTypeCatalog(
  customTypes: readonly ProjectDocumentType[] = [],
): DocumentTypePresentation[] {
  const seen = new Set<string>();
  const customs = sortCustomDocumentTypes(customTypes)
    .filter((type) => {
      if ((RESERVED_DOCUMENT_TYPE_KEY_SET as Set<string>).has(type.key)) return false;
      if (seen.has(type.key)) return false;
      seen.add(type.key);
      return true;
    })
    .map(customToPresentation);
  return [...getBuiltInDocumentTypePresentations(), ...customs];
}

/** Effective catalog for new choices: built-ins + enabled custom types. */
export function getEffectiveDocumentTypes(
  customTypes: readonly ProjectDocumentType[] = [],
): DocumentTypePresentation[] {
  return buildDocumentTypeCatalog(customTypes).filter(
    (type) => type.builtIn || type.enabled,
  );
}

/**
 * Resolve a document type key against the full catalog (disabled rows included)
 * and fall back deterministically for unknown/deleted keys.
 */
export function resolveDocumentTypePresentation(
  key: string,
  customTypes: readonly ProjectDocumentType[] = [],
): DocumentTypePresentation {
  const catalog = buildDocumentTypeCatalog(customTypes);
  return (
    catalog.find((entry) => entry.key === key) ??
    getFallbackDocumentTypePresentation(key)
  );
}

/**
 * Build options for a creation/edit surface: allowed built-ins (`report` is
 * never offered) in canonical order, followed by enabled custom types.
 * Tạo danh sách lựa chọn cho màn tạo/sửa: built-in hợp lệ (không gồm `report`)
 * theo thứ tự chuẩn, sau đó là custom type đang bật.
 *
 * @param customTypes Workspace custom type rows. / Các custom type của workspace.
 * @param allowedBuiltIns Built-in keys allowed on this surface. / Các built-in được phép trên surface này.
 * @returns Effective selectable type presentations. / Danh sách type hiệu lực có thể chọn.
 */
export function getDocumentTypeChoices(
  customTypes: readonly ProjectDocumentType[] = [],
  allowedBuiltIns: readonly BuiltInDocumentTypeKey[] = MANUAL_BUILT_IN_DOCUMENT_TYPE_ORDER,
): DocumentTypePresentation[] {
  const allowed = new Set<string>(
    allowedBuiltIns.filter((key) => key !== "report"),
  );
  return getEffectiveDocumentTypes(customTypes).filter(
    (type) => (type.builtIn && allowed.has(type.key)) || !type.builtIn,
  );
}

/**
 * All manual-authorship surfaces expose the same complete effective catalog:
 * every non-report built-in plus every enabled workspace custom type. Keeping the
 * per-surface keys preserves the existing call-site contract while preventing
 * type availability from depending on which dialog the user opened.
 */
export const DOCUMENT_TYPE_CHOICES_BY_SURFACE = {
  create: MANUAL_BUILT_IN_DOCUMENT_TYPE_ORDER,
  import: MANUAL_BUILT_IN_DOCUMENT_TYPE_ORDER,
  proposal: MANUAL_BUILT_IN_DOCUMENT_TYPE_ORDER,
} as const satisfies Record<string, readonly BuiltInDocumentTypeKey[]>;

/**
 * Build occurrence-driven filter entries for project document listings. A
 * registered built-in or custom type appears only while at least one project
 * document uses it; creation/import/proposal selectors remain the place where
 * users discover the complete enabled taxonomy. Disabled custom types stay
 * visible when they still have documents, and unknown legacy keys are appended
 * only when at least one document still uses them.
 * Tạo entry filter theo tài liệu thực có cho danh sách tài liệu project.
 * Built-in/custom type đã đăng ký chỉ hiện khi có ít nhất một tài liệu đang
 * dùng; selector tạo/import/proposal vẫn là nơi hiện đầy đủ taxonomy đang bật.
 * Custom type đã disable vẫn hiện nếu còn tài liệu, còn khóa legacy chưa đăng
 * ký chỉ thêm khi vẫn có tài liệu đang dùng.
 *
 * @param customTypes Workspace custom type rows, including disabled rows. / Custom type của workspace, gồm cả row đã disable.
 * @param typeCounts Current document counts keyed by raw type. / Số lượng tài liệu hiện tại theo type thô.
 * @returns Non-empty filter entries in catalog order followed by legacy keys. / Entry filter có tài liệu theo thứ tự catalog rồi đến khóa legacy.
 */
export function getDocumentTypeFilterEntries(
  customTypes: readonly ProjectDocumentType[] = [],
  typeCounts: Readonly<Record<string, number>> = {},
): DocumentTypePresentation[] {
  const fullCatalog = buildDocumentTypeCatalog(customTypes);
  const known = new Set(fullCatalog.map((entry) => entry.key));
  const catalog = fullCatalog.filter((entry) => (typeCounts[entry.key] || 0) > 0);
  const legacyKeys = Object.entries(typeCounts)
    .filter(([key, count]) => count > 0 && !known.has(key))
    .map(([key]) => key)
    .sort();
  return [
    ...catalog,
    ...legacyKeys.map((key) => getFallbackDocumentTypePresentation(key)),
  ];
}

/** Resolve a label string for rendering (custom labels bypass i18n). */
export function documentTypeLabel(
  presentation: DocumentTypePresentation,
  translate: (key: string) => string,
): string {
  if (presentation.label) return presentation.label;
  return translate(presentation.labelKey ?? DOCUMENT_TYPE_FALLBACK.labelKey);
}

/** Normalize a raw REST/API catalog payload into ProjectDocumentType rows. */
export function normalizeDocumentTypePayload(payload: unknown): ProjectDocumentType[] {
  const source = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object"
      ? ((payload as Record<string, unknown>).types ??
        (payload as Record<string, unknown>).documentTypes ??
        (payload as Record<string, unknown>).items ??
        (payload as Record<string, unknown>).data ??
        [])
      : [];
  if (!Array.isArray(source)) return [];
  return source
    .filter((row): row is Record<string, unknown> => !!row && typeof row === "object")
    .map((row) => {
      const rawPurpose =
        typeof row.purpose === "string"
          ? row.purpose
          : typeof row.description === "string"
            ? row.description
            : "";
      return {
        uuid: typeof row.uuid === "string" ? row.uuid : undefined,
        key: typeof row.key === "string" ? row.key : "",
        label: typeof row.label === "string" ? row.label : "",
        purpose: rawPurpose,
        color: typeof row.color === "string" ? row.color : null,
        icon: typeof row.icon === "string" ? row.icon : null,
        sortOrder: typeof row.sortOrder === "number" ? row.sortOrder : 0,
        enabled: row.enabled !== false,
        builtIn: row.builtIn === true || row.isBuiltIn === true,
        usageCount:
          typeof row.usageCount === "number" ? row.usageCount : undefined,
        createdAt: typeof row.createdAt === "string" ? row.createdAt : undefined,
        updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : undefined,
      };
    })
    .filter((row) => row.key.length > 0 && !row.builtIn);
}
