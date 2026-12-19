import { describe, expect, it } from "vitest";
import {
  BUILT_IN_DOCUMENT_TYPE_ORDER,
  DOCUMENT_TYPE_CHOICES_BY_SURFACE,
  DOCUMENT_TYPE_COLOR_PRESETS,
  buildDocumentTypeCatalog,
  documentTypeLabel,
  getDocumentTypeChoices,
  getEffectiveDocumentTypes,
  getDocumentTypeFilterEntries,
  getFallbackDocumentTypePresentation,
  normalizeDocumentTypeColor,
  normalizeDocumentTypeKey,
  normalizeDocumentTypePayload,
  resolveDocumentTypeColorClass,
  resolveDocumentTypeIconName,
  resolveDocumentTypePresentation,
  sortCustomDocumentTypes,
  validateDocumentTypeKey,
  type ProjectDocumentType,
} from "@/lib/document-types";

function custom(overrides: Partial<ProjectDocumentType> = {}): ProjectDocumentType {
  return {
    uuid: "type-1",
    key: "integration_req",
    label: "Integration Requirements",
    purpose: "External integration contracts",
    color: "#1976D2",
    icon: "ClipboardList",
    sortOrder: 1,
    enabled: true,
    ...overrides,
  };
}

describe("document-types canonical key validation", () => {
  it("normalizes by trimming and lowercasing", () => {
    expect(normalizeDocumentTypeKey("  Integration_Req  ")).toBe("integration_req");
  });

  it("accepts canonical keys and returns the normalized value", () => {
    expect(validateDocumentTypeKey("  Runbook_2 ")).toEqual({
      valid: true,
      normalized: "runbook_2",
      error: null,
    });
  });

  it("rejects empty, malformed, reserved and duplicate keys", () => {
    expect(validateDocumentTypeKey("   ").error).toBe("empty");
    expect(validateDocumentTypeKey("1abc").error).toBe("format");
    expect(validateDocumentTypeKey("bad-key").error).toBe("format");
    expect(validateDocumentTypeKey("a".repeat(33)).error).toBe("format");
    expect(validateDocumentTypeKey("PRD").error).toBe("reserved");
    expect(validateDocumentTypeKey("report").error).toBe("reserved");
    expect(validateDocumentTypeKey("Team_Guide", ["team_guide"]).error).toBe("duplicate");
  });
});

describe("document-types catalog composition", () => {
  it("orders built-ins in fixed order followed by custom rows by sortOrder then key", () => {
    const catalog = buildDocumentTypeCatalog([
      custom({ key: "zeta", sortOrder: 2 }),
      custom({ key: "alpha", sortOrder: 1 }),
      custom({ key: "beta", sortOrder: 1 }),
    ]);
    expect(catalog.slice(0, BUILT_IN_DOCUMENT_TYPE_ORDER.length).map((t) => t.key)).toEqual([
      ...BUILT_IN_DOCUMENT_TYPE_ORDER,
    ]);
    expect(catalog.slice(BUILT_IN_DOCUMENT_TYPE_ORDER.length).map((t) => t.key)).toEqual([
      "alpha",
      "beta",
      "zeta",
    ]);
  });

  it("filters out custom rows that collide with reserved keys or duplicate each other", () => {
    const catalog = buildDocumentTypeCatalog([
      custom({ key: "prd", label: "Shadow" }),
      custom({ key: "ops_guide", label: "First" }),
      custom({ key: "ops_guide", label: "Second" }),
    ]);
    const customs = catalog.filter((entry) => !entry.builtIn);
    expect(customs).toHaveLength(1);
    expect(customs[0].label).toBe("First");
  });

  it("effective catalog excludes disabled types; full catalog keeps them", () => {
    const types = [
      custom({ key: "enabled_type", enabled: true }),
      custom({ key: "disabled_type", enabled: false }),
    ];
    expect(getEffectiveDocumentTypes(types).map((t) => t.key)).toContain("enabled_type");
    expect(getEffectiveDocumentTypes(types).map((t) => t.key)).not.toContain("disabled_type");
    expect(buildDocumentTypeCatalog(types).map((t) => t.key)).toContain("disabled_type");
  });

  it("choices hide disabled custom types and never offer report as a new choice", () => {
    const choices = getDocumentTypeChoices(
      [
        custom({ key: "enabled_type", enabled: true }),
        custom({ key: "disabled_type", enabled: false }),
      ],
      DOCUMENT_TYPE_CHOICES_BY_SURFACE.create,
    );
    expect(choices.map((c) => c.key)).toEqual([
      "prd",
      "spec",
      "tech_design",
      "adr",
      "guide",
      "design",
      "note",
      "other",
      "enabled_type",
    ]);
    expect(choices.map((c) => c.key)).not.toContain("report");
    expect(choices.map((c) => c.key)).not.toContain("disabled_type");
  });


  it("filter entries only expose types present in documents, including disabled and legacy keys", () => {
    const entries = getDocumentTypeFilterEntries(
      [
        custom({ key: "enabled_type", enabled: true, sortOrder: 0 }),
        custom({ key: "disabled_type", enabled: false, sortOrder: 1 }),
      ],
      { legacy_removed: 2, prd: 1, disabled_type: 3 },
    );
    const keys = entries.map((entry) => entry.key);
    expect(keys).toEqual([
      "prd",
      "disabled_type",
      "legacy_removed",
    ]);
    expect(keys).not.toContain("enabled_type");
    expect(keys).not.toContain("spec");
    expect(entries.at(-1)).toEqual(
      expect.objectContaining({ key: "legacy_removed", fallback: true }),
    );
  });

  it("filter entries include an enabled custom type only after it has documents", () => {
    const types = [custom({ key: "enabled_type", enabled: true, sortOrder: 0 })];
    expect(getDocumentTypeFilterEntries(types, {}).map((entry) => entry.key)).toEqual([]);
    expect(getDocumentTypeFilterEntries(types, { enabled_type: 1 }).map((entry) => entry.key)).toEqual([
      "enabled_type",
    ]);
  });

  it("sorts custom types deterministically", () => {
    const sorted = sortCustomDocumentTypes([
      { key: "b", sortOrder: 1 },
      { key: "a", sortOrder: 1 },
      { key: "c", sortOrder: 0 },
    ]);
    expect(sorted.map((t) => t.key)).toEqual(["c", "a", "b"]);
  });
});

describe("document-types presentation resolution", () => {
  it("renders custom labels, purposes, colors and icons", () => {
    const presentation = resolveDocumentTypePresentation("integration_req", [custom()]);
    expect(presentation.builtIn).toBe(false);
    expect(presentation.fallback).toBe(false);
    expect(presentation.label).toBe("Integration Requirements");
    expect(presentation.purpose).toBe("External integration contracts");
    expect(presentation.colorClass).toBe(DOCUMENT_TYPE_COLOR_PRESETS.blue.colorClass);
    expect(presentation.icon).toBe("ClipboardList");
  });

  it("keeps disabled custom types resolvable for existing documents", () => {
    const presentation = resolveDocumentTypePresentation("integration_req", [
      custom({ enabled: false }),
    ]);
    expect(presentation.fallback).toBe(false);
    expect(presentation.enabled).toBe(false);
    expect(presentation.label).toBe("Integration Requirements");
  });

  it("uses a deterministic fallback for unknown or deleted custom keys", () => {
    const presentation = resolveDocumentTypePresentation("deleted_type", []);
    expect(presentation).toEqual(
      expect.objectContaining({
        key: "deleted_type",
        labelKey: "documents.typeOther",
        icon: "FileText",
        fallback: true,
        builtIn: false,
      }),
    );
    expect(resolveDocumentTypePresentation("prd", []).labelKey).toBe("documents.typePrd");
  });

  it("resolves labels for custom literal labels and translated built-in keys", () => {
    const t = (key: string) => `translated:${key}`;
    expect(documentTypeLabel(resolveDocumentTypePresentation("integration_req", [custom()]), t)).toBe(
      "Integration Requirements",
    );
    expect(documentTypeLabel(resolveDocumentTypePresentation("prd", []), t)).toBe(
      "translated:documents.typePrd",
    );
    expect(documentTypeLabel(getFallbackDocumentTypePresentation("gone"), t)).toBe(
      "translated:documents.typeOther",
    );
  });

  it("resolves color presets/hexes and icons with legacy/unknown fallbacks", () => {
    expect(resolveDocumentTypeColorClass("blue")).toBe(DOCUMENT_TYPE_COLOR_PRESETS.blue.colorClass);
    expect(resolveDocumentTypeColorClass("#5a9e6f")).toBe(DOCUMENT_TYPE_COLOR_PRESETS.green.colorClass);
    expect(resolveDocumentTypeColorClass("#123456")).toBe(
      DOCUMENT_TYPE_COLOR_PRESETS.gray.colorClass,
    );
    expect(resolveDocumentTypeColorClass(null)).toBe(DOCUMENT_TYPE_COLOR_PRESETS.gray.colorClass);

    expect(normalizeDocumentTypeColor("purple")).toBe("#6A4FB6");
    expect(normalizeDocumentTypeColor("#ad1457")).toBe("#AD1457");
    expect(normalizeDocumentTypeColor("#123456")).toBeNull();
    expect(normalizeDocumentTypeColor(" ")).toBeNull();

    expect(resolveDocumentTypeIconName("clipboard-list")).toBe("ClipboardList");
    expect(resolveDocumentTypeIconName("FileEdit")).toBe("FileEdit");
    expect(resolveDocumentTypeIconName("not-a-real-icon")).toBe("FileText");
    expect(resolveDocumentTypeIconName(null)).toBe("FileText");
  });
});

describe("document-types payload normalization", () => {
  it("normalizes wrapped service payloads and drops built-ins", () => {
    const rows = normalizeDocumentTypePayload({
      documentTypes: [
        {
          uuid: null,
          key: "prd",
          label: "PRD",
          purpose: "Built-in",
          color: "#1976D2",
          icon: "ClipboardList",
          sortOrder: 0,
          enabled: true,
          builtIn: true,
        },
        {
          uuid: "type-uuid",
          key: "runbook",
          label: "Runbook",
          description: "Ops runbooks",
          color: "#00796B",
          icon: "BookOpen",
          sortOrder: 3,
          enabled: false,
          builtIn: false,
        },
      ],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(
      expect.objectContaining({
        uuid: "type-uuid",
        key: "runbook",
        label: "Runbook",
        purpose: "Ops runbooks",
        enabled: false,
        sortOrder: 3,
      }),
    );
  });

  it("accepts arrays, data wrappers, and ignores malformed rows", () => {
    expect(normalizeDocumentTypePayload([{ key: "a", label: "A", purpose: "P" }])).toHaveLength(1);
    expect(
      normalizeDocumentTypePayload({ data: [{ key: "b", label: "B", purpose: "P" }] }),
    ).toHaveLength(1);
    expect(normalizeDocumentTypePayload({ items: [{ label: "missing key" }, null] })).toEqual([]);
    expect(normalizeDocumentTypePayload(null)).toEqual([]);
  });
});
