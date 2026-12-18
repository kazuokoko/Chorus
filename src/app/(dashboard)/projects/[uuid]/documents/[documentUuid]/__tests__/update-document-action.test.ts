import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetServerAuthContext = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth-server", () => ({
  getServerAuthContext: mockGetServerAuthContext,
}));

const mockDenyUnlessEntityAccess = vi.hoisted(() => vi.fn());
vi.mock("@/lib/project-access-action", () => ({
  denyUnlessEntityAccess: mockDenyUnlessEntityAccess,
}));

const mockGetDocumentByUuid = vi.hoisted(() => vi.fn());
const mockUpdateDocument = vi.hoisted(() => vi.fn());
vi.mock("@/services/document.service", () => ({
  getDocumentByUuid: mockGetDocumentByUuid,
  updateDocument: mockUpdateDocument,
}));

const mockRevalidatePath = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath: mockRevalidatePath }));

vi.mock("@/lib/logger", () => {
  const noopLogger = {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    child: vi.fn(),
  };
  noopLogger.child.mockReturnValue(noopLogger);
  return { default: noopLogger };
});

import { updateDocumentAction } from "../actions";

const DOCUMENT_UUID = "doc-1";
const PROJECT_UUID = "project-1";

beforeEach(() => {
  vi.clearAllMocks();
  mockGetServerAuthContext.mockResolvedValue({
    type: "user",
    companyUuid: "company-1",
    actorUuid: "user-1",
  });
  mockDenyUnlessEntityAccess.mockResolvedValue(null);
  mockGetDocumentByUuid.mockResolvedValue({ uuid: DOCUMENT_UUID, version: 2 });
  mockUpdateDocument.mockResolvedValue({ uuid: DOCUMENT_UUID, version: 3 });
});

describe("updateDocumentAction", () => {
  it("increments the version and attributes the audit snapshot to the acting user", async () => {
    const result = await updateDocumentAction(DOCUMENT_UUID, PROJECT_UUID, "# Edited content");

    expect(result).toEqual({ success: true });
    expect(mockUpdateDocument).toHaveBeenCalledWith(DOCUMENT_UUID, {
      content: "# Edited content",
      incrementVersion: true,
      createdByType: "user",
      createdByUuid: "user-1",
    });
    expect(mockRevalidatePath).toHaveBeenCalledWith(
      `/projects/${PROJECT_UUID}/documents/${DOCUMENT_UUID}`,
    );
    expect(mockRevalidatePath).toHaveBeenCalledWith(`/projects/${PROJECT_UUID}/documents`);
  });

  it("returns unauthorized without mutating when no auth context is present", async () => {
    mockGetServerAuthContext.mockResolvedValue(null);

    const result = await updateDocumentAction(DOCUMENT_UUID, PROJECT_UUID, "content");

    expect(result).toEqual({ success: false, error: "Unauthorized" });
    expect(mockUpdateDocument).not.toHaveBeenCalled();
  });

  it("does not update when the project-access gate denies access", async () => {
    mockDenyUnlessEntityAccess.mockResolvedValue({ success: false, error: "Insufficient access" });

    const result = await updateDocumentAction(DOCUMENT_UUID, PROJECT_UUID, "content");

    expect(result).toEqual({ success: false, error: "Insufficient access" });
    expect(mockUpdateDocument).not.toHaveBeenCalled();
  });

  it("returns not found when the document does not exist in the company", async () => {
    mockGetDocumentByUuid.mockResolvedValue(null);

    const result = await updateDocumentAction(DOCUMENT_UUID, PROJECT_UUID, "content");

    expect(result).toEqual({ success: false, error: "Document not found" });
    expect(mockUpdateDocument).not.toHaveBeenCalled();
  });
});
