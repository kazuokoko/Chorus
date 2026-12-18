import { describe, expect, it } from "vitest";
import {
  STATUS_UNKNOWN_SENTINEL,
  UNKNOWN_FALLBACK,
  resolveNodeStatusVisual,
} from "../node-status";
import { DOCUMENT_TYPE_COLOR_PRESETS, type ProjectDocumentType } from "@/lib/document-types";

const custom: ProjectDocumentType = {
  uuid: "type-integration",
  key: "integration_req",
  label: "Integration requirements",
  purpose: "External integration contracts",
  color: "#1976D2",
  icon: "ClipboardList",
  sortOrder: 0,
  enabled: true,
};

describe("resolveNodeStatusVisual custom document types", () => {
  it("resolves a custom type to its color pair and literal label", () => {
    const visual = resolveNodeStatusVisual("document", "integration_req", [custom]);
    expect(visual.label).toBe("Integration requirements");
    expect(visual.labelKey).toBe("documents.typeOther");
    expect(visual.colorClass).toBe(DOCUMENT_TYPE_COLOR_PRESETS.blue.colorClass);
    expect(visual.bg).toBe("#E3F2FD");
    expect(visual.fg).toBe("#1976D2");
    expect(visual.darkBg).toBe("#13253a");
    expect(visual.darkFg).toBe("#5AA9F0");
  });

  it("keeps disabled custom types resolvable for existing documents", () => {
    const visual = resolveNodeStatusVisual("document", "integration_req", [
      { ...custom, enabled: false },
    ]);
    expect(visual.label).toBe("Integration requirements");
    expect(visual).not.toEqual(UNKNOWN_FALLBACK);
  });

  it("falls back for unknown/deleted keys and keeps built-ins unchanged", () => {
    expect(resolveNodeStatusVisual("document", "deleted_type", [custom])).toEqual(UNKNOWN_FALLBACK);
    expect(resolveNodeStatusVisual("document", STATUS_UNKNOWN_SENTINEL, [custom])).toEqual(
      UNKNOWN_FALLBACK,
    );
    const builtin = resolveNodeStatusVisual("document", "prd", [custom]);
    expect(builtin.labelKey).toBe("documents.typePrd");
    expect(builtin.label).toBeUndefined();
  });
});
