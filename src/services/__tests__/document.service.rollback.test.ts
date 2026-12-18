import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  document: {
    deleteMany: vi.fn(),
  },
  documentVersion: {
    deleteMany: vi.fn(),
  },
  documentWorkflowRun: {
    findMany: vi.fn(),
  },
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockLogger = vi.hoisted(() => ({
  warn: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  child: vi.fn(),
}));
vi.mock("@/lib/logger", () => {
  mockLogger.child.mockReturnValue(mockLogger);
  return { default: mockLogger };
});

vi.mock("@/lib/uuid-resolver", () => ({ formatCreatedBy: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({ eventBus: { emitChange: vi.fn() } }));
vi.mock("@/services/activity.service", () => ({ createActivity: vi.fn() }));
vi.mock("@/services/document-workflow.service", () => ({
  computeContentHash: vi.fn(),
  handleDocumentsDeleted: vi.fn(),
  lockDocumentForUpdate: vi.fn(),
  publishDocumentDeletedCancellations: vi.fn(),
  snapshotDocument: vi.fn(),
}));

import { deleteSeedDocumentsForRollback } from "@/services/document.service";

const companyUuid = "company-0000-0000-0000-000000000001";
const seedA = "doc-seed-a";
const seedB = "doc-seed-b";

beforeEach(() => {
  vi.clearAllMocks();
  mockLogger.child.mockReturnValue(mockLogger);
  mockPrisma.documentWorkflowRun.findMany.mockResolvedValue([]);
  mockPrisma.documentVersion.deleteMany.mockResolvedValue({ count: 0 });
  mockPrisma.document.deleteMany.mockResolvedValue({ count: 0 });
  mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(mockPrisma));
});

describe("deleteSeedDocumentsForRollback", () => {
  it("deletes seed documents and their versions when no workflow run references them", async () => {
    await deleteSeedDocumentsForRollback({
      companyUuid,
      documentUuids: [seedA, seedB],
    });

    expect(mockPrisma.documentWorkflowRun.findMany).toHaveBeenCalledWith({
      where: {
        companyUuid,
        OR: [
          { documentUuid: { in: [seedA, seedB] } },
          { inputDocumentUuids: { hasSome: [seedA, seedB] } },
        ],
      },
      select: { documentUuid: true, inputDocumentUuids: true },
    });
    expect(mockPrisma.documentVersion.deleteMany).toHaveBeenCalledWith({
      where: { companyUuid, documentUuid: { in: [seedA, seedB] } },
    });
    expect(mockPrisma.document.deleteMany).toHaveBeenCalledWith({
      where: { companyUuid, uuid: { in: [seedA, seedB] } },
    });
  });

  it("refuses to delete a seed document referenced as a run primary documentUuid", async () => {
    mockPrisma.documentWorkflowRun.findMany.mockResolvedValue([
      { documentUuid: seedA, inputDocumentUuids: [] },
    ]);

    await deleteSeedDocumentsForRollback({
      companyUuid,
      documentUuids: [seedA, seedB],
    });

    expect(mockPrisma.documentVersion.deleteMany).toHaveBeenCalledWith({
      where: { companyUuid, documentUuid: { in: [seedB] } },
    });
    expect(mockPrisma.document.deleteMany).toHaveBeenCalledWith({
      where: { companyUuid, uuid: { in: [seedB] } },
    });
  });

  it("refuses to delete a seed document referenced in a run inputDocumentUuids bundle", async () => {
    mockPrisma.documentWorkflowRun.findMany.mockResolvedValue([
      { documentUuid: "other-primary", inputDocumentUuids: [seedB] },
    ]);

    await deleteSeedDocumentsForRollback({
      companyUuid,
      documentUuids: [seedA, seedB],
    });

    expect(mockPrisma.document.deleteMany).toHaveBeenCalledWith({
      where: { companyUuid, uuid: { in: [seedA] } },
    });
  });

  it("skips deletion entirely when every seed document is referenced by a run", async () => {
    mockPrisma.documentWorkflowRun.findMany.mockResolvedValue([
      { documentUuid: seedA, inputDocumentUuids: [seedB] },
    ]);

    await deleteSeedDocumentsForRollback({
      companyUuid,
      documentUuids: [seedA, seedB],
    });

    expect(mockPrisma.documentVersion.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.document.deleteMany).not.toHaveBeenCalled();
  });

  it("is a no-op for an empty seed document list", async () => {
    await deleteSeedDocumentsForRollback({ companyUuid, documentUuids: [] });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
});
