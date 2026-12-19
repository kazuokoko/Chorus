// Custom workspace document type validation in document write/read-filter paths.
// Covers: enabled custom acceptance, normalization, strict rejection
// (unknown/malformed/reserved/disabled/system report), unchanged-type update
// behavior for disabled/deleted registry rows, report protection and query count.

import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  document: {
    create: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  proposal: {
    findFirst: vi.fn(),
  },
  projectDocumentType: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  documentVersion: {
    create: vi.fn().mockResolvedValue({}),
  },
  $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mockPrisma)),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockFormatCreatedBy = vi.fn();
vi.mock("@/lib/uuid-resolver", () => ({
  formatCreatedBy: (...args: unknown[]) => mockFormatCreatedBy(...args),
}));

const mockEventBus = vi.hoisted(() => ({ emitChange: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({ eventBus: mockEventBus }));

const mockActivityService = vi.hoisted(() => ({ createActivity: vi.fn() }));
vi.mock("@/services/activity.service", () => mockActivityService);

const mockLogger = vi.hoisted(() => ({ warn: vi.fn(), child: vi.fn() }));
vi.mock("@/lib/logger", () => {
  mockLogger.child.mockReturnValue(mockLogger);
  return { default: mockLogger };
});

import {
  assertDocumentTypeAllowedForFilter,
  createDocument,
  createDocumentFromProposal,
  createSystemReportDocument,
  importExternalDocument,
  updateDocument,
} from "@/services/document.service";

const now = new Date("2026-03-13T00:00:00Z");
const companyUuid = "company-0000-0000-0000-000000000001";
const projectUuid = "project-0000-0000-0000-000000000001";
const docUuid = "doc-0000-0000-0000-000000000001";
const createdByUuid = "agent-0000-0000-0000-000000000001";

function customRow(overrides: Record<string, unknown> = {}) {
  return {
    uuid: "type-1",
    key: "integration_req",
    label: "Integration Requirements",
    purpose: "Integration constraints for external systems",
    color: "#123456",
    icon: "Plug",
    sortOrder: 1,
    enabled: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeDocRecord(overrides: Record<string, unknown> = {}) {
  return {
    uuid: docUuid,
    companyUuid,
    projectUuid,
    type: "prd",
    title: "Test Document",
    content: "# Test",
    version: 1,
    proposalUuid: null,
    createdByUuid,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

const createdByInfo = { type: "agent", uuid: createdByUuid, name: "PM Agent" };

beforeEach(() => {
  vi.clearAllMocks();
  mockFormatCreatedBy.mockResolvedValue(createdByInfo);
  mockPrisma.proposal.findFirst.mockResolvedValue(null);
  mockActivityService.createActivity.mockResolvedValue(undefined);
  mockLogger.child.mockReturnValue(mockLogger);
  mockPrisma.projectDocumentType.findMany.mockResolvedValue([]);
});

describe("createDocument — custom document types", () => {
  it("accepts an enabled custom type, normalizes the key, and reads the workspace catalog once", async () => {
    mockPrisma.projectDocumentType.findMany.mockResolvedValue([customRow()]);
    mockPrisma.document.create.mockResolvedValue(
      makeDocRecord({ type: "integration_req" }),
    );

    const result = await createDocument({
      companyUuid,
      projectUuid,
      type: "  Integration_Req ",
      title: "Integration Requirements",
      content: "Body",
      createdByUuid,
    });

    expect(result.type).toBe("integration_req");
    expect(mockPrisma.document.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ type: "integration_req" }),
      }),
    );
    expect(mockPrisma.projectDocumentType.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.projectDocumentType.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { companyUuid },
      }),
    );
  });

  it("accepts built-in types without a workspace catalog query", async () => {
    mockPrisma.document.create.mockResolvedValue(makeDocRecord({ type: "prd" }));

    const result = await createDocument({
      companyUuid,
      projectUuid,
      type: "PRD",
      title: "Requirements",
      createdByUuid,
    });

    expect(result.type).toBe("prd");
    expect(mockPrisma.projectDocumentType.findMany).not.toHaveBeenCalled();
  });

  it("rejects unknown, malformed, disabled and system-authored types before writing", async () => {
    mockPrisma.projectDocumentType.findMany.mockResolvedValue([
      customRow({ key: "runbook", enabled: false }),
    ]);

    for (const [type, pattern] of [
      ["missing_type", /not registered in workspace Settings/i],
      ["Bad Key!", /Invalid document type/i],
      ["report", /system-authored/i],
      ["runbook", /disabled; enable it in workspace Settings/i],
    ] as const) {
      await expect(
        createDocument({
          companyUuid,
          projectUuid,
          type,
          title: "Doc",
          createdByUuid,
        }),
      ).rejects.toThrow(pattern);
    }
    expect(mockPrisma.document.create).not.toHaveBeenCalled();
  });

  it("normal write path rejects report while the dedicated system report path allows it", async () => {
    mockPrisma.document.create.mockResolvedValue(
      makeDocRecord({ type: "report" }),
    );

    await expect(
      createDocument({
        companyUuid,
        projectUuid,
        type: "report",
        title: "Report",
        createdByUuid,
      }),
    ).rejects.toThrow(/system-authored/i);

    const report = await createSystemReportDocument({
      companyUuid,
      projectUuid,
      title: "Report",
      content: "## Summary\nDone",
      proposalUuid: "proposal-1",
      createdByUuid,
    });
    expect(report.type).toBe("report");
    expect(mockPrisma.projectDocumentType.findMany).not.toHaveBeenCalled();
  });
});

describe("updateDocument — unchanged-type edits vs type changes", () => {
  const existingRow = {
    uuid: docUuid,
    companyUuid,
    projectUuid,
    type: "runbook",
    createdByUuid,
  };

  it("allows title/content edits when the current custom type is disabled or deleted", async () => {
    mockPrisma.document.findFirst.mockResolvedValue(existingRow);
    mockPrisma.document.update.mockResolvedValue(makeDocRecord({ type: "runbook" }));

    await updateDocument(docUuid, { title: "Renamed" });
    await updateDocument(docUuid, { type: "runbook" });

    expect(mockPrisma.document.update).toHaveBeenCalledTimes(2);
    expect(mockPrisma.projectDocumentType.findMany).not.toHaveBeenCalled();
    const secondData = mockPrisma.document.update.mock.calls[1][0].data;
    expect(secondData.type).toBeUndefined();
  });

  it("allows an explicit unchanged custom type even when the registry row was deleted", async () => {
    mockPrisma.document.findFirst.mockResolvedValue(existingRow);
    mockPrisma.projectDocumentType.findMany.mockResolvedValue([]);
    mockPrisma.document.update.mockResolvedValue(makeDocRecord({ type: "runbook" }));

    await updateDocument(docUuid, { type: "RUNBOOK", title: "Case preserved" });

    expect(mockPrisma.document.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ title: "Case preserved" }),
      }),
    );
    expect(mockPrisma.projectDocumentType.findMany).not.toHaveBeenCalled();
  });

  it("rejects a change to disabled, deleted/unknown, malformed or report types", async () => {
    mockPrisma.document.findFirst.mockResolvedValue(existingRow);
    mockPrisma.projectDocumentType.findMany.mockResolvedValue([
      customRow({ key: "disabled_type", enabled: false }),
    ]);

    for (const [type, pattern] of [
      ["disabled_type", /disabled; enable it in workspace Settings/i],
      ["deleted_type", /not registered in workspace Settings/i],
      ["Bad Key!", /Invalid document type/i],
      ["report", /system-authored/i],
    ] as const) {
      await expect(updateDocument(docUuid, { type })).rejects.toThrow(pattern);
    }
    expect(mockPrisma.document.update).not.toHaveBeenCalled();
  });

  it("rejects explicitly assigning report even when the current document is already report", async () => {
    mockPrisma.document.findFirst.mockResolvedValue({
      ...existingRow,
      type: "report",
    });

    await expect(updateDocument(docUuid, { type: "report" })).rejects.toThrow(/system-authored/i);
    expect(mockPrisma.document.update).not.toHaveBeenCalled();
    expect(mockPrisma.projectDocumentType.findMany).not.toHaveBeenCalled();
  });

  it("accepts a change to an enabled custom type with one catalog query", async () => {
    mockPrisma.document.findFirst.mockResolvedValue(existingRow);
    mockPrisma.projectDocumentType.findMany.mockResolvedValue([
      customRow({ key: "integration_req", enabled: true }),
    ]);
    mockPrisma.document.update.mockResolvedValue(
      makeDocRecord({ type: "integration_req" }),
    );

    const result = await updateDocument(docUuid, { type: " Integration_Req " });

    expect(result.type).toBe("integration_req");
    expect(mockPrisma.projectDocumentType.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.document.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ type: "integration_req" }),
      }),
    );
  });
});

describe("importExternalDocument, createDocumentFromProposal and filter validation", () => {
  it("import accepts an enabled custom type and rejects system/unknown types", async () => {
    mockPrisma.projectDocumentType.findMany.mockResolvedValue([customRow()]);
    mockPrisma.document.create.mockResolvedValue(
      makeDocRecord({ type: "integration_req" }),
    );

    const imported = await importExternalDocument({
      companyUuid,
      projectUuid,
      title: "Imported",
      type: "integration_req",
      content: "External content",
      sourceType: "external_paste",
      importedBy: createdByUuid,
    });
    expect(imported.type).toBe("integration_req");

    await expect(
      importExternalDocument({
        companyUuid,
        projectUuid,
        title: "Report import",
        type: "report",
        content: "Body",
        sourceType: "external_paste",
        importedBy: createdByUuid,
      }),
    ).rejects.toThrow(/system-authored/i);
  });

  it("createDocumentFromProposal validates the materialized type", async () => {
    mockPrisma.projectDocumentType.findMany.mockResolvedValue([customRow()]);
    mockPrisma.document.create.mockResolvedValue(
      makeDocRecord({ type: "integration_req", proposalUuid: "proposal-1" }),
    );

    const created = await createDocumentFromProposal(
      companyUuid,
      projectUuid,
      "proposal-1",
      createdByUuid,
      { type: "integration_req", title: "Draft", content: "Content" },
    );
    expect(created.type).toBe("integration_req");

    await expect(
      createDocumentFromProposal(
        companyUuid,
        projectUuid,
        "proposal-1",
        createdByUuid,
        { type: "unknown_type", title: "Draft", content: "Content" },
      ),
    ).rejects.toThrow(/not registered in workspace Settings/i);
  });

  it("filter validation allows report/built-ins/enabled or disabled custom and rejects unknown/malformed", async () => {
    mockPrisma.projectDocumentType.findMany.mockResolvedValue([
      customRow({ key: "integration_req", enabled: true }),
      customRow({ uuid: "type-2", key: "runbook", enabled: false }),
    ]);

    await expect(assertDocumentTypeAllowedForFilter(companyUuid, projectUuid, "report"))
      .resolves.toMatchObject({ key: "report" });
    await expect(assertDocumentTypeAllowedForFilter(companyUuid, projectUuid, "PRD"))
      .resolves.toMatchObject({ key: "prd", builtIn: true });
    await expect(assertDocumentTypeAllowedForFilter(companyUuid, projectUuid, "integration_req"))
      .resolves.toMatchObject({ key: "integration_req", builtIn: false });

    await expect(assertDocumentTypeAllowedForFilter(companyUuid, projectUuid, "runbook"))
      .resolves.toMatchObject({ key: "runbook", builtIn: false });
    await expect(assertDocumentTypeAllowedForFilter(companyUuid, projectUuid, "missing_type"))
      .rejects.toThrow(/not registered in workspace Settings/i);
    await expect(assertDocumentTypeAllowedForFilter(companyUuid, projectUuid, "Bad Key!"))
      .rejects.toThrow(/Invalid document type/i);
  });
});
