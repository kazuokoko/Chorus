// MCP document-type discovery/management tools + custom-type validation on
// document create/update/filter and proposal draft tools.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { z } from "zod";

const mockDocumentTypeService = vi.hoisted(() => ({
  listEffectiveDocumentTypes: vi.fn(),
  listManagedDocumentTypes: vi.fn(),
  createDocumentType: vi.fn(),
  updateDocumentType: vi.fn(),
  deleteDocumentType: vi.fn(),
}));

const mockDocumentService = vi.hoisted(() => ({
  createDocument: vi.fn(),
  updateDocument: vi.fn(),
  getDocument: vi.fn(),
  listDocuments: vi.fn(),
  listDocumentsByProposalUuids: vi.fn(),
  createSystemReportDocument: vi.fn(),
  assertDocumentTypeAllowedForFilter: vi.fn(),
}));

const mockProposalService = vi.hoisted(() => ({
  addDocumentDraft: vi.fn(),
  updateDocumentDraft: vi.fn(),
}));

const mockProjectService = vi.hoisted(() => ({
  getProjectByUuid: vi.fn(),
  projectExists: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/services/document-type.service", () => mockDocumentTypeService);
vi.mock("@/services/document.service", () => mockDocumentService);
vi.mock("@/services/proposal.service", () => mockProposalService);
vi.mock("@/services/project.service", () => mockProjectService);
vi.mock("@/services/task.service", () => ({}));
vi.mock("@/services/activity.service", () => ({}));
vi.mock("@/services/session.service", () => ({}));
vi.mock("@/services/checkin.service", () => ({}));
vi.mock("@/services/idea.service", () => ({}));
vi.mock("@/services/comment.service", () => ({}));
vi.mock("@/services/assignment.service", () => ({}));
vi.mock("@/services/notification.service", () => ({}));
vi.mock("@/services/elaboration.service", () => ({}));
vi.mock("@/services/project-group.service", () => ({}));
vi.mock("@/services/mention.service", () => ({}));
vi.mock("@/services/search.service", () => ({}));
vi.mock("@/services/agent.service", () => ({ getAgentByUuid: vi.fn() }));
vi.mock("@/services/reference-artifact.service", () => ({
  createReferences: vi.fn(),
  createReference: vi.fn(),
  updateReference: vi.fn(),
  deleteReference: vi.fn(),
  REFERENCE_TYPES: ["docs", "repo", "issue_pr", "paper_blog"],
  REFERENCE_TARGET_TYPES: ["proposal", "task", "idea"],
}));

import { ApiError } from "@/lib/api-handler";
import type { AgentAuthContext } from "@/types/auth";
import type { Permission } from "@/lib/authz/types";
import { registerPmTools } from "@/mcp/tools/pm";
import { registerPublicTools } from "@/mcp/tools/public";
import {
  TOOL_PERMISSIONS,
  TOOL_READ_PERMISSIONS,
  getToolProjectAccessPolicy,
} from "@/mcp/tools/permission-map";

type ToolHandler = (params: Record<string, unknown>) => Promise<{
  content: { type: string; text: string }[];
  isError?: boolean;
}>;
type ToolEntry = { config: { description?: string; inputSchema?: z.ZodType }; handler: ToolHandler };

const tools: Record<string, ToolEntry> = {};

const fakeMcpServer = {
  registerTool: (name: string, config: ToolEntry["config"], handler: ToolHandler) => {
    tools[name] = { config, handler };
  },
};

const COMPANY = "company-1";
const ACTOR = "agent-1";
const PROJECT = "project-1";
const TYPE_UUID = "type-1";

function makeAuth(permissions: Permission[]): AgentAuthContext {
  return {
    type: "agent",
    companyUuid: COMPANY,
    actorUuid: ACTOR,
    agentName: "Test Agent",
    roles: [],
    permissions,
  };
}

function registerAll(permissions: Permission[]) {
  Object.keys(tools).forEach((k) => delete tools[k]);
  const auth = makeAuth(permissions);
  registerPublicTools(fakeMcpServer as never, auth);
  registerPmTools(fakeMcpServer as never, auth);
}

const fullDto = {
  uuid: TYPE_UUID,
  key: "integration_req",
  label: "Integration Requirements",
  purpose: "Integration constraints for external systems",
  color: "#123456",
  icon: "Plug",
  sortOrder: 1,
  enabled: true,
  builtIn: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockProjectService.getProjectByUuid.mockResolvedValue({ uuid: PROJECT, name: "P" });
  mockProjectService.projectExists.mockResolvedValue(true);
  mockDocumentTypeService.listEffectiveDocumentTypes.mockResolvedValue([fullDto]);
  mockDocumentTypeService.listManagedDocumentTypes.mockResolvedValue([fullDto]);
  mockDocumentService.listDocumentsByProposalUuids.mockResolvedValue([]);
});

describe("document-type MCP permission and access wiring", () => {
  it("gates management tools on document:write and read discovery on document:read viewer access", () => {
    expect(TOOL_PERMISSIONS.chorus_pm_create_document_type).toBe("document:write");
    expect(TOOL_PERMISSIONS.chorus_pm_update_document_type).toBe("document:write");
    expect(TOOL_PERMISSIONS.chorus_pm_delete_document_type).toBe("document:write");
    expect(TOOL_READ_PERMISSIONS.chorus_get_document_types).toBe("document:read");
    expect(getToolProjectAccessPolicy("chorus_get_document_types")).toEqual({
      scope: "resource",
      required: "viewer",
    });
    for (const tool of [
      "chorus_pm_create_document_type",
      "chorus_pm_update_document_type",
      "chorus_pm_delete_document_type",
    ]) {
      expect(getToolProjectAccessPolicy(tool)).toEqual({
        scope: "resource",
        required: "editor",
      });
    }
  });

  it("registers management tools only with document:write; discovery stays available", () => {
    registerAll(["document:read"]);
    expect(tools.chorus_get_document_types).toBeDefined();
    expect(tools.chorus_pm_create_document_type).toBeUndefined();
    expect(tools.chorus_pm_update_document_type).toBeUndefined();
    expect(tools.chorus_pm_delete_document_type).toBeUndefined();

    registerAll(["document:read", "document:write"]);
    expect(tools.chorus_pm_create_document_type).toBeDefined();
    expect(tools.chorus_pm_update_document_type).toBeDefined();
    expect(tools.chorus_pm_delete_document_type).toBeDefined();
  });
});

describe("chorus_get_document_types", () => {
  it("returns the effective catalog with full metadata fields", async () => {
    registerAll(["document:read"]);
    const result = await tools.chorus_get_document_types.handler({ projectUuid: PROJECT });
    expect(result.isError).toBeUndefined();
    const payload = JSON.parse(result.content[0].text);
    expect(payload.documentTypes[0]).toMatchObject({
      key: "integration_req",
      label: "Integration Requirements",
      purpose: "Integration constraints for external systems",
      color: "#123456",
      icon: "Plug",
      sortOrder: 1,
      enabled: true,
    });
    expect(mockDocumentTypeService.listEffectiveDocumentTypes).toHaveBeenCalledWith(COMPANY, PROJECT);
    expect(mockDocumentTypeService.listManagedDocumentTypes).not.toHaveBeenCalled();
  });

  it("includeDisabled=true returns the management catalog", async () => {
    registerAll(["document:read"]);
    const result = await tools.chorus_get_document_types.handler({
      projectUuid: PROJECT,
      includeDisabled: true,
    });
    expect(result.isError).toBeUndefined();
    expect(mockDocumentTypeService.listManagedDocumentTypes).toHaveBeenCalledWith(COMPANY, PROJECT);
  });
});

describe("document-type management tools", () => {
  it("create delegates to the shared service contract with project-scoped actor metadata", async () => {
    mockDocumentTypeService.createDocumentType.mockResolvedValue(fullDto);
    registerAll(["document:write"]);

    const result = await tools.chorus_pm_create_document_type.handler({
      projectUuid: PROJECT,
      key: "integration_req",
      label: "Integration Requirements",
      purpose: "Integration constraints",
      color: "#123456",
      icon: "Plug",
      sortOrder: 1,
      enabled: true,
    });

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toEqual({ documentType: fullDto });
    expect(mockDocumentTypeService.createDocumentType).toHaveBeenCalledWith({
      companyUuid: COMPANY,
      projectUuid: PROJECT,
      key: "integration_req",
      label: "Integration Requirements",
      purpose: "Integration constraints",
      color: "#123456",
      icon: "Plug",
      sortOrder: 1,
      enabled: true,
      actorUuid: ACTOR,
    });
  });

  it("update delegates to the shared service", async () => {
    mockDocumentTypeService.updateDocumentType.mockResolvedValue({ ...fullDto, enabled: false });
    registerAll(["document:write"]);

    const result = await tools.chorus_pm_update_document_type.handler({
      projectUuid: PROJECT,
      typeUuid: TYPE_UUID,
      enabled: false,
    });

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text).documentType.enabled).toBe(false);
    expect(mockDocumentTypeService.updateDocumentType).toHaveBeenCalledWith(
      expect.objectContaining({
        companyUuid: COMPANY,
        projectUuid: PROJECT,
        typeUuid: TYPE_UUID,
        enabled: false,
        actorUuid: ACTOR,
      }),
    );
  });

  it("delete returns the service result and surfaces 409 usageCount + disable hint", async () => {
    mockDocumentTypeService.deleteDocumentType.mockResolvedValueOnce({
      deleted: true,
      uuid: TYPE_UUID,
      key: "integration_req",
    });
    registerAll(["document:write"]);

    const ok = await tools.chorus_pm_delete_document_type.handler({
      projectUuid: PROJECT,
      typeUuid: TYPE_UUID,
    });
    expect(ok.isError).toBeUndefined();
    expect(JSON.parse(ok.content[0].text)).toEqual({
      deleted: true,
      uuid: TYPE_UUID,
      key: "integration_req",
    });

    mockDocumentTypeService.deleteDocumentType.mockRejectedValueOnce(
      new ApiError(
        "CONFLICT",
        "Document type is used by 2 documents; disable it instead of deleting",
        409,
        {
          usageCount: 2,
          hint: "Disable this document type instead of deleting it; existing documents keep referencing it.",
        },
      ),
    );
    const conflict = await tools.chorus_pm_delete_document_type.handler({
      projectUuid: PROJECT,
      typeUuid: TYPE_UUID,
    });
    expect(conflict.isError).toBe(true);
    expect(conflict.content[0].text).toContain("used by 2 documents");
    expect(conflict.content[0].text).toContain("Disable this document type");
  });

  it("surfaces validation errors from the shared service as actionable isError text", async () => {
    mockDocumentTypeService.createDocumentType.mockRejectedValue(
      new ApiError("VALIDATION_ERROR", "Document type key 'prd' is reserved for a built-in or system type", 400),
    );
    registerAll(["document:write"]);

    const result = await tools.chorus_pm_create_document_type.handler({
      projectUuid: PROJECT,
      key: "prd",
      label: "Bad",
      purpose: "Bad",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("reserved for a built-in or system type");
  });
});

describe("document create/update/filter and draft tools accept custom types", () => {
  it("chorus_pm_create_document accepts an arbitrary custom type string and delegates validation", async () => {
    mockDocumentService.createDocument.mockResolvedValue({
      uuid: "doc-1",
      title: "Integration",
      type: "integration_req",
    });
    registerAll(["document:write"]);

    const result = await tools.chorus_pm_create_document.handler({
      projectUuid: PROJECT,
      type: "integration_req",
      title: "Integration",
    });
    expect(result.isError).toBeUndefined();
    expect(mockDocumentService.createDocument).toHaveBeenCalledWith(
      expect.objectContaining({ type: "integration_req", projectUuid: PROJECT }),
    );

    mockDocumentService.createDocument.mockRejectedValueOnce(
      new ApiError("VALIDATION_ERROR", "Document type 'report' is system-authored and cannot be set through normal document writes", 400),
    );
    const rejected = await tools.chorus_pm_create_document.handler({
      projectUuid: PROJECT,
      type: "report",
      title: "Report",
    });
    expect(rejected.isError).toBe(true);
    expect(rejected.content[0].text).toContain("system-authored");
  });

  it("chorus_pm_update_document passes custom type changes through service validation", async () => {
    mockDocumentService.getDocument.mockResolvedValue({ uuid: "doc-1", type: "integration_req" });
    mockDocumentService.updateDocument.mockResolvedValue({
      uuid: "doc-1",
      version: 2,
      type: "integration_req",
    });
    registerAll(["document:write"]);

    const result = await tools.chorus_pm_update_document.handler({
      documentUuid: "doc-1",
      type: "integration_req",
    });
    expect(result.isError).toBeUndefined();
    expect(mockDocumentService.updateDocument).toHaveBeenCalledWith(
      "doc-1",
      expect.objectContaining({ type: "integration_req" }),
    );

    mockDocumentService.updateDocument.mockRejectedValueOnce(
      new ApiError("VALIDATION_ERROR", "Document type 'report' is system-authored and cannot be set through normal document writes", 400),
    );
    const rejected = await tools.chorus_pm_update_document.handler({
      documentUuid: "doc-1",
      type: "report",
    });
    expect(rejected.isError).toBe(true);
    expect(rejected.content[0].text).toContain("system-authored");
  });

  it("chorus_get_documents validates filter types and passes the normalized key", async () => {
    mockDocumentService.assertDocumentTypeAllowedForFilter.mockResolvedValue({
      key: "integration_req",
      builtIn: false,
    });
    mockDocumentService.listDocuments.mockResolvedValue({ documents: [], total: 0 });
    registerAll(["document:read"]);

    const ok = await tools.chorus_get_documents.handler({
      projectUuid: PROJECT,
      type: " Integration_Req ",
    });
    expect(ok.isError).toBeUndefined();
    expect(mockDocumentService.assertDocumentTypeAllowedForFilter).toHaveBeenCalledWith(
      COMPANY,
      PROJECT,
      " Integration_Req ",
    );
    expect(mockDocumentService.listDocuments).toHaveBeenCalledWith(
      expect.objectContaining({ type: "integration_req" }),
    );

    mockDocumentService.assertDocumentTypeAllowedForFilter.mockRejectedValueOnce(
      new ApiError("VALIDATION_ERROR", "Document type 'runbook' is disabled; enable it in workspace Settings or choose another type", 400),
    );
    const rejected = await tools.chorus_get_documents.handler({
      projectUuid: PROJECT,
      type: "runbook",
    });
    expect(rejected.isError).toBe(true);
    expect(rejected.content[0].text).toContain("disabled; enable it in workspace Settings");
  });

  it("draft tools pass custom types to the proposal service and surface validation errors", async () => {
    mockProposalService.addDocumentDraft.mockResolvedValue({
      uuid: "proposal-1",
      documentDrafts: [{ uuid: "draft-1", title: "Integration" }],
    });
    mockProposalService.updateDocumentDraft.mockResolvedValue({
      uuid: "proposal-1",
    });
    registerAll(["document:write", "proposal:write"]);

    const added = await tools.chorus_pm_add_document_draft.handler({
      proposalUuid: "proposal-1",
      type: "integration_req",
      title: "Integration",
      content: "x".repeat(120),
    });
    expect(added.isError).toBeUndefined();
    expect(mockProposalService.addDocumentDraft).toHaveBeenCalledWith(
      "proposal-1",
      COMPANY,
      expect.objectContaining({ type: "integration_req" }),
    );

    const updated = await tools.chorus_pm_update_document_draft.handler({
      proposalUuid: "proposal-1",
      draftUuid: "draft-1",
      type: "integration_req",
    });
    expect(updated.isError).toBeUndefined();
    expect(mockProposalService.updateDocumentDraft).toHaveBeenCalledWith(
      "proposal-1",
      COMPANY,
      "draft-1",
      { type: "integration_req" },
    );

    mockProposalService.addDocumentDraft.mockRejectedValueOnce(
      new ApiError("VALIDATION_ERROR", "Document draft \"Bad\" uses system-authored document type \"report\", which cannot be used in proposal drafts", 400),
    );
    const rejected = await tools.chorus_pm_add_document_draft.handler({
      proposalUuid: "proposal-1",
      type: "report",
      title: "Bad",
      content: "x".repeat(120),
    });
    expect(rejected.isError).toBe(true);
    expect(rejected.content[0].text).toContain("system-authored");
  });
});
