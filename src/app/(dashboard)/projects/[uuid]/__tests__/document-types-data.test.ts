import { beforeEach, describe, expect, it, vi } from "vitest";

const { listManagedDocumentTypes } = vi.hoisted(() => ({
  listManagedDocumentTypes: vi.fn(),
}));

vi.mock("@/services/document-type.service", () => ({
  listManagedDocumentTypes,
}));

import { loadProjectCustomDocumentTypes } from "../document-types-data";

describe("loadProjectCustomDocumentTypes", () => {
  beforeEach(() => {
    listManagedDocumentTypes.mockReset();
  });

  it("maps managed built-ins and custom rows to the serializable catalog shape", async () => {
    listManagedDocumentTypes.mockResolvedValue([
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
        createdAt: null,
        updatedAt: null,
      },
      {
        uuid: "type-1",
        key: "runbook",
        label: "Runbook",
        purpose: "Ops",
        color: "#00796B",
        icon: "BookOpen",
        sortOrder: 2,
        enabled: false,
        builtIn: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
    ]);

    const result = await loadProjectCustomDocumentTypes("company-1", "project-1");
    expect(listManagedDocumentTypes).toHaveBeenCalledWith("company-1", "project-1");
    expect(result).toEqual([
      {
        uuid: "type-1",
        key: "runbook",
        label: "Runbook",
        purpose: "Ops",
        color: "#00796B",
        icon: "BookOpen",
        sortOrder: 2,
        enabled: false,
        builtIn: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
    ]);
  });

  it("falls back to built-ins when the registry read fails", async () => {
    listManagedDocumentTypes.mockRejectedValue(new Error("db down"));
    await expect(
      loadProjectCustomDocumentTypes("company-1", "project-1"),
    ).resolves.toEqual([]);
  });
});
