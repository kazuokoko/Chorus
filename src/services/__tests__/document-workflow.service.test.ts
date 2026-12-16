import { beforeEach, describe, expect, it, vi } from "vitest";

// ===== Prisma mock =====
const calls = vi.hoisted(() => [] as string[]);
const runState = vi.hoisted(() => ({ active: false }));

const mockTx = vi.hoisted(() => ({
  document: { findFirst: vi.fn() },
  $queryRaw: vi.fn(),
  documentWorkflowRun: { findFirst: vi.fn(), create: vi.fn() },
  documentVersion: { create: vi.fn() },
}));

const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  ACTIVE_RUN_STATUSES,
  TERMINAL_RUN_STATUSES,
  computeContentHash,
  hasActiveRun,
  isActiveRunStatus,
  snapshotDocument,
  startDocumentWorkflowRun,
} from "@/services/document-workflow.service";

const companyUuid = "company-0000-0000-0000-000000000001";
const projectUuid = "project-0000-0000-0000-000000000001";
const documentUuid = "doc-0000-0000-0000-000000000001";
const createdByUuid = "agent-0000-0000-0000-000000000001";

function makeDocument(overrides: Record<string, unknown> = {}) {
  return {
    uuid: documentUuid,
    companyUuid,
    projectUuid,
    version: 3,
    title: "Test Doc",
    type: "prd",
    content: "# hello",
    ...overrides,
  };
}

const startParams = {
  companyUuid,
  documentUuid,
  surveyScope: "document_only",
  assigneeType: "agent",
  assigneeUuid: createdByUuid,
  createdByType: "agent",
  createdByUuid,
};

let txChain: Promise<unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  runState.active = false;
  txChain = Promise.resolve();

  // Serialize mock transactions like a row lock would: the next callback starts
  // only after the previous transaction finishes.
  mockPrisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) => {
    const run = txChain.then(() => fn(mockTx));
    txChain = run.catch(() => undefined);
    return run;
  });

  mockTx.$queryRaw.mockImplementation(async () => {
    calls.push("lock");
    return [{ uuid: documentUuid }];
  });
  mockTx.document.findFirst.mockImplementation(async () => {
    calls.push("readDocument");
    return makeDocument();
  });
  mockTx.documentWorkflowRun.findFirst.mockImplementation(async () => {
    calls.push("checkActiveRun");
    return runState.active ? { uuid: "run-existing" } : null;
  });
  mockTx.documentVersion.create.mockImplementation(async () => {
    calls.push("snapshot");
    return {
      uuid: "ver-0000-0000-0000-000000000001",
      version: 3,
      contentHash: "deadbeef".repeat(8),
    };
  });
  mockTx.documentWorkflowRun.create.mockImplementation(async () => {
    calls.push("createRun");
    runState.active = true;
    return {
      uuid: "run-0000-0000-0000-000000000001",
      companyUuid,
      projectUuid,
      documentUuid,
      workflowType: "document_first",
      status: "surveying",
      surveyScope: "document_only",
      assigneeType: "agent",
      assigneeUuid: createdByUuid,
      inputDocumentVersion: 3,
      inputDocumentVersionUuid: "ver-0000-0000-0000-000000000001",
      inputContentHash: "deadbeef".repeat(8),
      createdAt: new Date("2026-12-16T00:00:00Z"),
      updatedAt: new Date("2026-12-16T00:00:00Z"),
    };
  });
});

describe("document-workflow.service status helpers", () => {
  it("classifies active vs terminal statuses", () => {
    for (const status of ACTIVE_RUN_STATUSES) expect(isActiveRunStatus(status)).toBe(true);
    for (const status of TERMINAL_RUN_STATUSES) expect(isActiveRunStatus(status)).toBe(false);
    expect(isActiveRunStatus("bogus")).toBe(false);
  });

  it("computes a stable SHA-256 content hash", () => {
    expect(computeContentHash("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(computeContentHash(null)).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });
});

describe("hasActiveRun", () => {
  it("returns true when a non-terminal run exists and scopes the query by companyUuid", async () => {
    mockTx.documentWorkflowRun.findFirst.mockResolvedValue({ uuid: "run-active" });
    await expect(
      hasActiveRun(mockTx as never, companyUuid, projectUuid, documentUuid),
    ).resolves.toBe(true);
    expect(mockTx.documentWorkflowRun.findFirst).toHaveBeenCalledWith({
      where: {
        companyUuid,
        projectUuid,
        documentUuid,
        status: { in: [...ACTIVE_RUN_STATUSES] },
      },
      select: { uuid: true },
    });
  });

  it("returns false when no active run exists", async () => {
    mockTx.documentWorkflowRun.findFirst.mockResolvedValue(null);
    await expect(
      hasActiveRun(mockTx as never, companyUuid, projectUuid, documentUuid),
    ).resolves.toBe(false);
  });
});

describe("snapshotDocument", () => {
  it("writes a weak scalar documentUuid with denormalized title/type/hash", async () => {
    const result = await snapshotDocument(
      mockTx as never,
      makeDocument(),
      "update",
      "agent",
      createdByUuid,
    );
    expect(mockTx.documentVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        documentUuid, // weak scalar ref — no relation
        documentTitle: "Test Doc",
        documentType: "prd",
        version: 3,
        snapshotReason: "update",
        contentHash: computeContentHash("# hello"),
      }),
      select: { uuid: true, version: true, contentHash: true },
    });
    expect(result.version).toBe(3);
  });
});

describe("startDocumentWorkflowRun", () => {
  it("locks the Document row BEFORE reading it, snapshotting it, and inserting a run", async () => {
    const run = await startDocumentWorkflowRun(startParams);

    expect(calls).toEqual([
      "lock",
      "readDocument",
      "checkActiveRun",
      "snapshot",
      "createRun",
    ]);
    // The tagged-template lock call serializes concurrent starts for the doc.
    expect(mockTx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mockTx.$queryRaw.mock.calls[0])).toContain("FOR UPDATE");
    expect(JSON.stringify(mockTx.$queryRaw.mock.calls[0])).toContain(documentUuid);
    expect(mockTx.$queryRaw.mock.calls[0]).toContain(companyUuid);
    // Reads and active-run check are tenant-scoped.
    expect(mockTx.document.findFirst).toHaveBeenCalledWith({
      where: { uuid: documentUuid, companyUuid },
    });
    expect(mockTx.documentWorkflowRun.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ companyUuid, projectUuid, documentUuid }),
      }),
    );
    expect(mockTx.documentVersion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ snapshotReason: "survey_input" }),
      }),
    );
    expect(mockTx.documentWorkflowRun.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          documentUuid,
          status: "surveying",
          inputDocumentVersion: 3,
          inputDocumentVersionUuid: "ver-0000-0000-0000-000000000001",
        }),
      }),
    );
    expect(run.uuid).toBe("run-0000-0000-0000-000000000001");
  });

  it("rejects when the document is not found (post-lock read returns null)", async () => {
    mockTx.document.findFirst.mockImplementation(async () => {
      calls.push("readDocument");
      return null;
    });
    await expect(startDocumentWorkflowRun(startParams)).rejects.toThrow("Document not found");
    expect(mockTx.documentWorkflowRun.create).not.toHaveBeenCalled();
    // Lock still acquired before existence read.
    expect(calls).toEqual(["lock", "readDocument"]);
  });

  it("rejects when an active (non-terminal) run already exists", async () => {
    runState.active = true;
    await expect(startDocumentWorkflowRun(startParams)).rejects.toThrow(
      /active document workflow run already exists/i,
    );
    expect(mockTx.documentWorkflowRun.create).not.toHaveBeenCalled();
  });

  it("rejects all but one of two concurrent start attempts for the same document", async () => {
    const results = await Promise.allSettled([
      startDocumentWorkflowRun(startParams),
      startDocumentWorkflowRun(startParams),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      message: expect.stringMatching(/active document workflow run already exists/i),
    });
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(2);
    // Serialized by the Document lock: the second transaction locks before its
    // own read/check and never inserts a second run.
    expect(calls.filter((c) => c === "lock")).toHaveLength(2);
    expect(calls.filter((c) => c === "createRun")).toHaveLength(1);
    expect(calls.indexOf("lock")).toBeLessThan(calls.indexOf("readDocument"));
  });

  it("passes through cwd pin metadata and repoScanConfig", async () => {
    await startDocumentWorkflowRun({
      ...startParams,
      surveyScope: "document_and_code",
      cwdSource: "registered_instance",
      cwdHost: "host-1",
      runtimeCwd: "/app/repo",
      repoScanConfig: { include: ["src/**"] },
    });
    expect(mockTx.documentWorkflowRun.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          surveyScope: "document_and_code",
          cwdSource: "registered_instance",
          cwdHost: "host-1",
          runtimeCwd: "/app/repo",
          repoScanConfig: { include: ["src/**"] },
        }),
      }),
    );
  });
});
