// Unit coverage for the shared project workflow-settings invariant (tech design §D2).
import { describe, expect, it } from "vitest";
import { resolveWorkflowSettingsUpdate, WORKFLOW_TYPES } from "@/lib/workflow-settings";

describe("resolveWorkflowSettingsUpdate", () => {
  it("exposes only idea_first and document_first as built-in workflow types", () => {
    expect([...WORKFLOW_TYPES]).toEqual(["idea_first", "document_first"]);
  });

  it("enables document_first and sets defaultWorkflowType together", () => {
    expect(
      resolveWorkflowSettingsUpdate(
        { documentFirstEnabled: false, defaultWorkflowType: "idea_first" },
        { documentFirstEnabled: true, defaultWorkflowType: "document_first" },
      ),
    ).toEqual({ documentFirstEnabled: true, defaultWorkflowType: "document_first" });
  });

  it("disabling documentFirstEnabled atomically resets defaultWorkflowType to idea_first", () => {
    expect(
      resolveWorkflowSettingsUpdate(
        { documentFirstEnabled: true, defaultWorkflowType: "document_first" },
        { documentFirstEnabled: false },
      ),
    ).toEqual({ documentFirstEnabled: false, defaultWorkflowType: "idea_first" });
  });

  it("rejects disabling while explicitly requesting document_first default", () => {
    expect(() =>
      resolveWorkflowSettingsUpdate(
        { documentFirstEnabled: true, defaultWorkflowType: "document_first" },
        { documentFirstEnabled: false, defaultWorkflowType: "document_first" },
      ),
    ).toThrow(/documentFirstEnabled is false/i);
  });

  it("rejects enabling document_first default while the capability stays disabled", () => {
    expect(() =>
      resolveWorkflowSettingsUpdate(
        { documentFirstEnabled: false, defaultWorkflowType: "idea_first" },
        { defaultWorkflowType: "document_first" },
      ),
    ).toThrow(/documentFirstEnabled is false/i);
  });

  it("rejects unknown default workflow types", () => {
    expect(() =>
      resolveWorkflowSettingsUpdate(
        { documentFirstEnabled: true, defaultWorkflowType: "idea_first" },
        { defaultWorkflowType: "waterfall" },
      ),
    ).toThrow(/Invalid defaultWorkflowType/i);
  });

  it("repairs an inconsistent disabled+document_first row back to idea_first", () => {
    expect(
      resolveWorkflowSettingsUpdate(
        { documentFirstEnabled: false, defaultWorkflowType: "document_first" },
        { defaultWorkflowType: "idea_first" },
      ),
    ).toEqual({ defaultWorkflowType: "idea_first" });
    expect(
      resolveWorkflowSettingsUpdate(
        { documentFirstEnabled: false, defaultWorkflowType: "document_first" },
        { documentFirstEnabled: false },
      ),
    ).toEqual({ documentFirstEnabled: false, defaultWorkflowType: "idea_first" });
  });

  it("keeps the capability unchanged when only the default changes to an allowed type", () => {
    expect(
      resolveWorkflowSettingsUpdate(
        { documentFirstEnabled: true, defaultWorkflowType: "document_first" },
        { defaultWorkflowType: "idea_first" },
      ),
    ).toEqual({ defaultWorkflowType: "idea_first" });
    // No field change → empty update (never writes unrelated columns).
    expect(
      resolveWorkflowSettingsUpdate(
        { documentFirstEnabled: true, defaultWorkflowType: "document_first" },
        {},
      ),
    ).toEqual({});
  });
});
