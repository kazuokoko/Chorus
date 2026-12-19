import { beforeEach, describe, expect, it, vi } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  documentWorkflowRun: { findMany: vi.fn() },
  document: { findMany: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  ACTIVE_RUN_STATUSES,
  TERMINAL_RUN_STATUSES,
  listActiveRunsByProject,
} from "@/services/document-workflow.service";
import { isActiveRunStatus, isTerminalRunStatus } from "@/lib/workflow-run-status";

const companyUuid = "company-0000-0000-0000-000000000001";
const projectUuid = "project-0000-0000-0000-000000000001";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("listActiveRunsByProject", () => {
  it("queries only active runs for the company/project and enriches document titles", async () => {
    const createdAt = new Date("2026-12-18T01:00:00Z");
    const updatedAt = new Date("2026-12-18T02:00:00Z");
    mockPrisma.documentWorkflowRun.findMany.mockResolvedValue([
      {
        uuid: "run-1",
        projectUuid,
        documentUuid: "doc-1",
        status: "surveying",
        surveyScope: "document_only",
        createdAt,
        updatedAt,
      },
      {
        uuid: "run-2",
        projectUuid,
        documentUuid: "doc-missing",
        status: "implementing",
        surveyScope: "document_and_code",
        createdAt,
        updatedAt,
      },
    ]);
    mockPrisma.document.findMany.mockResolvedValue([
      { uuid: "doc-1", title: "Feature spec", type: "spec" },
    ]);

    const runs = await listActiveRunsByProject({ companyUuid, projectUuid });

    expect(mockPrisma.documentWorkflowRun.findMany).toHaveBeenCalledWith({
      where: {
        companyUuid,
        projectUuid,
        status: { in: [...ACTIVE_RUN_STATUSES] },
      },
      orderBy: { updatedAt: "desc" },
      select: {
        uuid: true,
        projectUuid: true,
        documentUuid: true,
        status: true,
        surveyScope: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    expect(mockPrisma.document.findMany).toHaveBeenCalledWith({
      where: {
        companyUuid,
        projectUuid,
        uuid: { in: ["doc-1", "doc-missing"] },
      },
      select: { uuid: true, title: true, type: true },
    });
    expect(runs).toEqual([
      {
        uuid: "run-1",
        projectUuid,
        documentUuid: "doc-1",
        status: "surveying",
        surveyScope: "document_only",
        createdAt,
        updatedAt,
        documentTitle: "Feature spec",
        documentType: "spec",
      },
      {
        uuid: "run-2",
        projectUuid,
        documentUuid: "doc-missing",
        status: "implementing",
        surveyScope: "document_and_code",
        createdAt,
        updatedAt,
        documentTitle: null,
        documentType: null,
      },
    ]);
  });

  it("returns early without a document query when there are no active runs", async () => {
    mockPrisma.documentWorkflowRun.findMany.mockResolvedValue([]);

    const runs = await listActiveRunsByProject({ companyUuid, projectUuid });

    expect(runs).toEqual([]);
    expect(mockPrisma.document.findMany).not.toHaveBeenCalled();
  });

  it("classifies every status with the shared active/terminal helpers", () => {
    for (const status of ACTIVE_RUN_STATUSES) {
      expect(isActiveRunStatus(status)).toBe(true);
      expect(isTerminalRunStatus(status)).toBe(false);
    }
    for (const status of TERMINAL_RUN_STATUSES) {
      expect(isActiveRunStatus(status)).toBe(false);
      expect(isTerminalRunStatus(status)).toBe(true);
    }
  });
});
