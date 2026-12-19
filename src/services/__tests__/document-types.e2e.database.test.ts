// End-to-end verification for workspace-scoped custom document types.
//
// Drives the REAL REST routes, UI client helpers, MCP tool handlers and
// services over an isolated in-memory PostgreSQL (PGlite) database. Only
// authentication extraction (so routes/tools can be called directly), the
// event bus transport and logger output are mocked.

import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { PrismaClient } from "../../generated/prisma/client";
import type { AgentAuthContext, AuthContext } from "@/types/auth";
import type { Permission } from "@/lib/authz/types";

const mocks = vi.hoisted(() => {
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn(),
  };
  logger.child.mockReturnValue(logger);
  return {
    db: null as unknown as PrismaClient,
    auth: { current: null as AuthContext | null },
    logger,
  };
});

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
vi.mock("@/lib/prisma", () => ({ get prisma() { return mocks.db; } }));
vi.mock("@/lib/event-bus", () => ({
  eventBus: {
    emit: vi.fn(),
    emitChange: vi.fn(),
    emitPresence: vi.fn(),
    emitProjectAccessChanged: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
  },
  controlEventName: (connectionUuid: string) => `control:${connectionUuid}`,
}));
vi.mock("@/lib/logger", () => ({
  default: mocks.logger,
  createRequestLogger: () => mocks.logger,
}));
vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    getAuthContext: vi.fn(async () => (mocks.auth.current ? { ...mocks.auth.current } : null)),
  };
});

import { GET as listTypesRoute, POST as createTypeRoute } from "@/app/api/projects/[uuid]/document-types/route";
import {
  GET as getTypeRoute,
  PATCH as updateTypeRoute,
  DELETE as deleteTypeRoute,
} from "@/app/api/projects/[uuid]/document-types/[typeUuid]/route";
import { GET as listGlobalTypesRoute, POST as createGlobalTypeRoute } from "@/app/api/document-types/route";
import {
  PATCH as updateGlobalTypeRoute,
  DELETE as deleteGlobalTypeRoute,
} from "@/app/api/document-types/[typeUuid]/route";
import { GET as listDocumentsRoute, POST as createDocumentRoute } from "@/app/api/projects/[uuid]/documents/route";
import { GET as getDocumentRoute, PATCH as updateDocumentRoute } from "@/app/api/documents/[uuid]/route";
import { POST as approveProposalRoute } from "@/app/api/proposals/[uuid]/approve/route";
import {
  createProjectDocumentType,
  deleteProjectDocumentType,
  fetchProjectDocumentTypes,
  updateProjectDocumentType,
} from "@/lib/document-types-client";
import {
  getDocumentTypeChoices,
  resolveDocumentTypePresentation,
  type ProjectDocumentType,
} from "@/lib/document-types";
import * as documentService from "@/services/document.service";
import * as proposalService from "@/services/proposal.service";
import { enablePresence } from "@/mcp/tools/presence";
import { enableToolCallLogging } from "@/mcp/tools/tool-logger";
import { registerPublicTools } from "@/mcp/tools/public";
import { registerPmTools } from "@/mcp/tools/pm";
import { registerAdminTools } from "@/mcp/tools/admin";

type JsonBody = Record<string, unknown>;
type ToolResult = { content: Array<{ type: string; text: string }>; isError?: boolean };
type ToolHandler = (params: Record<string, unknown>) => Promise<ToolResult>;
type ToolEntry = { handler: ToolHandler };

let database: PGlite;
let server: PGLiteSocketServer;
let directory: string;
let pool: pg.Pool;
let db: PrismaClient;

let companyA: string;
let companyB: string;
let editorUser: string;
let viewerUser: string;
let otherUser: string;
let projectA: string;
let projectB: string;
let projectForeign: string;
let writerAgent: string;
let adminAgent: string;
let viewerAgent: string;

let editorAuth: AuthContext;
let viewerAuth: AuthContext;
let otherAuth: AuthContext;
let writerMcpAuth: AgentAuthContext;
let viewerWriterMcpAuth: AgentAuthContext;
let adminMcpAuth: AgentAuthContext;

const writerPermissions: Permission[] = [
  "document:read",
  "document:write",
  "proposal:read",
  "proposal:write",
  "project:read",
];
const adminPermissions: Permission[] = [...writerPermissions, "proposal:admin", "task:read", "task:write"];

function setAuth(auth: AuthContext | null) {
  mocks.auth.current = auth;
}

function makeRequest(url: string, init?: { method?: string; body?: unknown }): NextRequest {
  return new NextRequest(new URL(url, "http://localhost:3000"), {
    method: init?.method ?? "GET",
    ...(init?.body !== undefined
      ? { body: JSON.stringify(init.body), headers: { "content-type": "application/json" } }
      : {}),
  });
}

function projectContext(uuid: string) {
  return { params: Promise.resolve({ uuid }) };
}

function typeContext(uuid: string, typeUuid: string) {
  return { params: Promise.resolve({ uuid, typeUuid }) };
}

function entityContext(uuid: string) {
  return { params: Promise.resolve({ uuid }) };
}

async function json<T = JsonBody>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function parseToolJson(result: ToolResult): JsonBody {
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return JSON.parse(result.content[0].text) as JsonBody;
}

function registerMcp(actor: AgentAuthContext): Record<string, ToolEntry> {
  const handlers: Record<string, ToolEntry> = {};
  const serverLike = {
    registerTool(name: string, _config: unknown, handler: ToolHandler) {
      handlers[name] = { handler };
    },
  };
  enableToolCallLogging(serverLike as unknown as McpServer, actor);
  enablePresence(serverLike as unknown as McpServer, actor);
  registerPublicTools(serverLike as unknown as McpServer, actor);
  registerPmTools(serverLike as unknown as McpServer, actor);
  registerAdminTools(serverLike as unknown as McpServer, actor);
  return handlers;
}

/** Route the UI client's fetch calls to the real REST route handlers. */
function installUiFetch() {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw, "http://localhost:3000");
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body !== undefined && init?.body !== null ? String(init.body) : undefined;
    const request = new NextRequest(url, {
      method,
      ...(body !== undefined
        ? { body, headers: { "content-type": "application/json" } }
        : {}),
    });
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] === "api" && parts[1] === "document-types") {
      if (!parts[2]) {
        if (method === "GET") return listGlobalTypesRoute(request, { params: Promise.resolve({}) });
        if (method === "POST") return createGlobalTypeRoute(request, { params: Promise.resolve({}) });
      } else {
        const context = { params: Promise.resolve({ typeUuid: parts[2] }) };
        if (method === "PATCH") return updateGlobalTypeRoute(request, context);
        if (method === "DELETE") return deleteGlobalTypeRoute(request, context);
      }
    }
    if (parts[0] === "api" && parts[1] === "projects" && parts[3] === "document-types") {
      if (!parts[4]) {
        if (method === "GET") return listTypesRoute(request, projectContext(parts[2]));
        if (method === "POST") return createTypeRoute(request, projectContext(parts[2]));
      } else {
        const context = typeContext(parts[2], parts[4]);
        if (method === "PATCH") return updateTypeRoute(request, context);
        if (method === "DELETE") return deleteTypeRoute(request, context);
      }
    }
    throw new Error(`Unhandled UI client fetch: ${method} ${url.pathname}`);
  });
}

async function createProposalDraft(): Promise<string> {
  const proposal = await db.proposal.create({
    data: {
      companyUuid: companyA,
      projectUuid: projectA,
      title: "Custom type proposal",
      inputType: "document",
      inputUuids: [],
      status: "draft",
      createdByUuid: writerAgent,
      createdByType: "agent",
    },
  });
  return proposal.uuid;
}

beforeAll(async () => {
  vi.stubEnv("NEXTAUTH_SECRET", "isolated-document-types-e2e-secret");
  database = new PGlite();
  for (const migration of (await readdir("prisma/migrations")).filter((name) => /^\d/.test(name)).sort()) {
    await database.exec(await readFile(join("prisma/migrations", migration, "migration.sql"), "utf8"));
  }
  directory = await mkdtemp(join(tmpdir(), "chorus-document-types-e2e-"));
  server = new PGLiteSocketServer({ db: database, path: join(directory, ".s.PGSQL.5432") });
  await server.start();
  pool = new pg.Pool({ host: directory, port: 5432, database: "postgres", user: "postgres", max: 1 });
  db = new PrismaClient({ adapter: new PrismaPg(pool) });
  mocks.db = db;
}, 60_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await db?.$disconnect();
  await pool?.end();
  await server?.stop();
  await database?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.logger.child.mockReturnValue(mocks.logger);
  const companyRowA = await db.company.create({ data: { name: `Doc types A ${Date.now()}-${Math.random()}` } });
  const companyRowB = await db.company.create({ data: { name: `Doc types B ${Date.now()}-${Math.random()}` } });
  companyA = companyRowA.uuid;
  companyB = companyRowB.uuid;
  editorUser = (await db.user.create({
    data: { companyUuid: companyA, oidcSub: `editor-${Math.random()}` },
  })).uuid;
  viewerUser = (await db.user.create({
    data: { companyUuid: companyA, oidcSub: `viewer-${Math.random()}` },
  })).uuid;
  otherUser = (await db.user.create({
    data: { companyUuid: companyB, oidcSub: `other-${Math.random()}` },
  })).uuid;

  projectA = (await db.project.create({
    data: {
      companyUuid: companyA,
      name: "Project A",
      visibility: "private",
      createdByUuid: editorUser,
    },
  })).uuid;
  projectB = (await db.project.create({
    data: {
      companyUuid: companyA,
      name: "Project B",
      visibility: "private",
      createdByUuid: editorUser,
    },
  })).uuid;
  projectForeign = (await db.project.create({
    data: {
      companyUuid: companyB,
      name: "Foreign project",
      visibility: "private",
      createdByUuid: otherUser,
    },
  })).uuid;

  await db.projectMember.createMany({
    data: [
      { companyUuid: companyA, projectUuid: projectA, userUuid: editorUser, role: "editor" },
      { companyUuid: companyA, projectUuid: projectA, userUuid: viewerUser, role: "viewer" },
      { companyUuid: companyA, projectUuid: projectB, userUuid: editorUser, role: "editor" },
      { companyUuid: companyB, projectUuid: projectForeign, userUuid: otherUser, role: "admin" },
    ],
  });

  writerAgent = (await db.agent.create({
    data: {
      companyUuid: companyA,
      name: "Writer Agent",
      roles: ["pm_agent"],
      ownerUuid: editorUser,
    },
  })).uuid;
  adminAgent = (await db.agent.create({
    data: {
      companyUuid: companyA,
      name: "Admin Agent",
      roles: ["admin_agent"],
      ownerUuid: editorUser,
    },
  })).uuid;
  viewerAgent = (await db.agent.create({
    data: {
      companyUuid: companyA,
      name: "Viewer Agent",
      roles: ["pm_agent"],
      ownerUuid: viewerUser,
    },
  })).uuid;

  editorAuth = { type: "user", companyUuid: companyA, actorUuid: editorUser };
  viewerAuth = { type: "user", companyUuid: companyA, actorUuid: viewerUser };
  otherAuth = { type: "user", companyUuid: companyB, actorUuid: otherUser };
  writerMcpAuth = {
    type: "agent",
    companyUuid: companyA,
    actorUuid: writerAgent,
    ownerUuid: editorUser,
    roles: ["pm_agent"],
    permissions: writerPermissions,
    agentName: "Writer Agent",
  };
  viewerWriterMcpAuth = {
    type: "agent",
    companyUuid: companyA,
    actorUuid: viewerAgent,
    ownerUuid: viewerUser,
    roles: ["pm_agent"],
    permissions: writerPermissions,
    agentName: "Viewer Agent",
  };
  adminMcpAuth = {
    type: "agent",
    companyUuid: companyA,
    actorUuid: adminAgent,
    ownerUuid: editorUser,
    roles: ["admin_agent"],
    permissions: adminPermissions,
    agentName: "Admin Agent",
  };
  setAuth(editorAuth);
});

describe("custom document types end-to-end", () => {
  it("creates via UI client/REST/MCP, displays/filters, and enforces delete-in-use across REST, UI client and MCP", async () => {
    installUiFetch();

    // 1. UI client creates a custom type (canonical key normalization).
    const uiCreated = await createProjectDocumentType(projectA, {
      key: "  Integration_Req ",
      label: "Integration Requirements",
      purpose: "Constraints for external integrations",
      color: "#1976D2",
      icon: "FileCheck",
      sortOrder: 1,
    });
    expect(uiCreated.ok).toBe(true);
    if (!uiCreated.ok) throw new Error("UI client create failed");
    const custom = uiCreated.data;
    expect(custom).toMatchObject({
      key: "integration_req",
      label: "Integration Requirements",
      purpose: "Constraints for external integrations",
      enabled: true,
      builtIn: false,
    });
    expect(custom.uuid).toBeTruthy();

    // UI management fetch returns the custom row (built-ins filtered out).
    const uiFetched = await fetchProjectDocumentTypes(projectA);
    expect(uiFetched.ok).toBe(true);
    if (!uiFetched.ok) throw new Error("UI client fetch failed");
    expect(uiFetched.data.map((row) => row.key)).toEqual(["integration_req"]);

    // 2. REST effective catalog: fixed built-ins in order, then enabled custom.
    setAuth(editorAuth);
    const restList = await listTypesRoute(makeRequest(`/api/projects/${projectA}/document-types`), projectContext(projectA));
    expect(restList.status).toBe(200);
    const restListBody = await json(restList);
    const restTypes = (restListBody.data as { documentTypes: Array<Record<string, unknown>> }).documentTypes;
    expect(restTypes.filter((type) => type.builtIn).map((type) => type.key)).toEqual([
      "prd",
      "spec",
      "tech_design",
      "adr",
      "guide",
      "design",
      "note",
      "other",
    ]);
    expect(restTypes.find((type) => type.key === "integration_req")).toMatchObject({
      label: "Integration Requirements",
      purpose: "Constraints for external integrations",
      color: "#1976D2",
      icon: "FileCheck",
      sortOrder: 1,
      enabled: true,
      builtIn: false,
    });

    // 3. MCP discovers the same metadata.
    const writerTools = registerMcp(writerMcpAuth);
    const mcpTypes = parseToolJson(await writerTools.chorus_get_document_types.handler({ projectUuid: projectA }));
    const mcpTypeList = mcpTypes.documentTypes as Array<Record<string, unknown>>;
    expect(mcpTypeList.find((type) => type.key === "integration_req")).toMatchObject({
      label: "Integration Requirements",
      purpose: "Constraints for external integrations",
      color: "#1976D2",
      icon: "FileCheck",
      sortOrder: 1,
      enabled: true,
    });

    // 4. REST creates a document with the custom type; MCP creates another.
    const restDocResponse = await createDocumentRoute(
      makeRequest(`/api/projects/${projectA}/documents`, {
        method: "POST",
        body: { type: "integration_req", title: "Integration REST Doc", content: "REST content" },
      }),
      projectContext(projectA),
    );
    expect(restDocResponse.status).toBe(200);
    const restDoc = (await json(restDocResponse)).data as Record<string, unknown>;
    expect(restDoc.type).toBe("integration_req");

    const mcpDocResult = await writerTools.chorus_pm_create_document.handler({
      projectUuid: projectA,
      type: "integration_req",
      title: "Integration MCP Doc",
      content: "MCP content",
    });
    const mcpDoc = parseToolJson(mcpDocResult);
    expect(mcpDoc.type).toBe("integration_req");

    // 5. REST and MCP filter by the custom type.
    const restFiltered = await listDocumentsRoute(
      makeRequest(`/api/projects/${projectA}/documents?type=integration_req&pageSize=20`),
      projectContext(projectA),
    );
    expect(restFiltered.status).toBe(200);
    const restFilteredBody = await json(restFiltered);
    expect(restFilteredBody.meta).toMatchObject({ total: 2 });
    expect((restFilteredBody.data as Array<Record<string, unknown>>).every((doc) => doc.type === "integration_req")).toBe(true);

    const mcpFiltered = parseToolJson(await writerTools.chorus_get_documents.handler({
      projectUuid: projectA,
      type: " Integration_Req ",
    }));
    expect(mcpFiltered.total).toBe(2);
    expect((mcpFiltered.documents as Array<Record<string, unknown>>).every((doc) => doc.type === "integration_req")).toBe(true);

    // 6. MCP updates the document title with the custom type.
    const mcpUpdated = parseToolJson(await writerTools.chorus_pm_update_document.handler({
      documentUuid: mcpDoc.uuid as string,
      title: "Integration MCP Doc v2",
      type: "integration_req",
    }));
    expect(mcpUpdated).toMatchObject({ type: "integration_req", version: 2 });

    // 7. Proposal draft accepts the custom type via MCP.
    const proposalUuid = await createProposalDraft();
    const draftResult = parseToolJson(await writerTools.chorus_pm_add_document_draft.handler({
      proposalUuid,
      type: "integration_req",
      title: "Draft with custom type",
      content: "x".repeat(120),
    }));
    expect(draftResult).toMatchObject({ proposalUuid, action: "document_draft_added" });
    const storedProposal = await db.proposal.findUniqueOrThrow({ where: { uuid: proposalUuid } });
    const drafts = storedProposal.documentDrafts as Array<Record<string, unknown>>;
    expect(drafts[0].type).toBe("integration_req");

    // 8. UI presentation/filter helpers render custom metadata and exclude report from choices.
    const customRows: ProjectDocumentType[] = [custom];
    const presentation = resolveDocumentTypePresentation("integration_req", customRows);
    expect(presentation).toMatchObject({
      key: "integration_req",
      label: "Integration Requirements",
      purpose: "Constraints for external integrations",
      enabled: true,
      builtIn: false,
      fallback: false,
    });
    const choices = getDocumentTypeChoices(customRows);
    expect(choices.map((choice) => choice.key)).toContain("integration_req");
    expect(choices.map((choice) => choice.key)).not.toContain("report");

    // 9. UI client disables the type; effective catalog hides it, management keeps it.
    const disabled = await updateProjectDocumentType(projectA, custom.uuid as string, { enabled: false });
    expect(disabled.ok).toBe(true);
    if (!disabled.ok) throw new Error("UI client update failed");
    expect(disabled.data.enabled).toBe(false);

    const effectiveAfterDisable = await json(await listTypesRoute(
      makeRequest(`/api/projects/${projectA}/document-types`),
      projectContext(projectA),
    ));
    const effectiveTypes = (effectiveAfterDisable.data as { documentTypes: Array<Record<string, unknown>> }).documentTypes;
    expect(effectiveTypes.find((type) => type.key === "integration_req")).toBeUndefined();

    const managedAfterDisable = await json(await listTypesRoute(
      makeRequest(`/api/projects/${projectA}/document-types?includeDisabled=true`),
      projectContext(projectA),
    ));
    const managedTypes = (managedAfterDisable.data as { documentTypes: Array<Record<string, unknown>> }).documentTypes;
    expect(managedTypes.find((type) => type.key === "integration_req")).toMatchObject({ enabled: false });

    const mcpEffective = parseToolJson(await writerTools.chorus_get_document_types.handler({ projectUuid: projectA }));
    expect((mcpEffective.documentTypes as Array<Record<string, unknown>>).find((type) => type.key === "integration_req")).toBeUndefined();
    const mcpManaged = parseToolJson(await writerTools.chorus_get_document_types.handler({
      projectUuid: projectA,
      includeDisabled: true,
    }));
    expect((mcpManaged.documentTypes as Array<Record<string, unknown>>).find((type) => type.key === "integration_req")).toMatchObject({
      enabled: false,
    });

    // Disabled type stays visible/resolvable for existing documents in the UI catalog.
    const disabledPresentation = resolveDocumentTypePresentation("integration_req", [
      { ...custom, enabled: false },
    ]);
    expect(disabledPresentation).toMatchObject({ label: "Integration Requirements", enabled: false, fallback: false });

    // 10. Deleting a used type returns the same 409 usageCount + disable hint across REST, UI client and MCP.
    const restDelete = await deleteTypeRoute(
      makeRequest(`/api/projects/${projectA}/document-types/${custom.uuid}`, { method: "DELETE" }),
      typeContext(projectA, custom.uuid as string),
    );
    expect(restDelete.status).toBe(409);
    const restDeleteBody = await json(restDelete);
    expect(restDeleteBody).toMatchObject({
      success: false,
      error: {
        code: "CONFLICT",
        details: { usageCount: 2 },
      },
    });
    expect(String((restDeleteBody.error as { details: { hint: string } }).details.hint)).toContain("Disable this document type");

    setAuth(editorAuth);
    const uiDelete = await deleteProjectDocumentType(projectA, custom.uuid as string);
    expect(uiDelete.ok).toBe(false);
    if (uiDelete.ok) throw new Error("UI delete should fail for used type");
    expect(uiDelete.error.code).toBe("CONFLICT");
    expect(uiDelete.error.usageCount).toBe(2);
    expect(uiDelete.error.hint).toContain("Disable this document type");

    const mcpDelete = await writerTools.chorus_pm_delete_document_type.handler({
      projectUuid: projectA,
      typeUuid: custom.uuid,
    });
    expect(mcpDelete.isError).toBe(true);
    expect(mcpDelete.content[0].text).toContain("used by 2 documents");
    expect(mcpDelete.content[0].text).toContain("Disable this document type");

    // 11. Unused types can be safely deleted via REST, MCP and UI client.
    setAuth(editorAuth);
    const restUnused = await createTypeRoute(
      makeRequest(`/api/projects/${projectA}/document-types`, {
        method: "POST",
        body: { key: "rest_temp", label: "REST Temp", purpose: "Temporary REST type" },
      }),
      projectContext(projectA),
    );
    expect(restUnused.status).toBe(200);
    const restUnusedType = ((await json(restUnused)).data as { documentType: Record<string, unknown> }).documentType;
    const restUnusedDelete = await deleteTypeRoute(
      makeRequest(`/api/projects/${projectA}/document-types/${restUnusedType.uuid}`, { method: "DELETE" }),
      typeContext(projectA, restUnusedType.uuid as string),
    );
    expect(restUnusedDelete.status).toBe(200);
    const restUnusedGet = await getTypeRoute(
      makeRequest(`/api/projects/${projectA}/document-types/${restUnusedType.uuid}`),
      typeContext(projectA, restUnusedType.uuid as string),
    );
    expect(restUnusedGet.status).toBe(404);

    const mcpUnused = parseToolJson(await writerTools.chorus_pm_create_document_type.handler({
      projectUuid: projectA,
      key: "mcp_temp",
      label: "MCP Temp",
      purpose: "Temporary MCP type",
    }));
    const mcpUnusedType = mcpUnused.documentType as Record<string, unknown>;
    const mcpUnusedDelete = parseToolJson(await writerTools.chorus_pm_delete_document_type.handler({
      projectUuid: projectA,
      typeUuid: mcpUnusedType.uuid,
    }));
    expect(mcpUnusedDelete).toMatchObject({ deleted: true, key: "mcp_temp" });

    const uiUnused = await createProjectDocumentType(projectA, {
      key: "ui_temp",
      label: "UI Temp",
      purpose: "Temporary UI type",
    });
    expect(uiUnused.ok).toBe(true);
    if (!uiUnused.ok) throw new Error("UI unused create failed");
    const uiUnusedDelete = await deleteProjectDocumentType(projectA, uiUnused.data.uuid as string);
    expect(uiUnusedDelete.ok).toBe(true);
  });

  it("keeps non-type edits working for disabled/deleted types, rejects type changes to them, and revalidates proposal drafts on approval", async () => {
    installUiFetch();
    const writerTools = registerMcp(writerMcpAuth);

    // Create a custom type and use it on a document.
    setAuth(editorAuth);
    const createType = async (key: string, label: string) => {
      const response = await createTypeRoute(
        makeRequest(`/api/projects/${projectA}/document-types`, {
          method: "POST",
          body: { key, label, purpose: `${label} purpose` },
        }),
        projectContext(projectA),
      );
      expect(response.status).toBe(200);
      return ((await json(response)).data as { documentType: Record<string, unknown> }).documentType;
    };
    const lifecycleType = await createType("lifecycle_type", "Lifecycle Type");
    const docCreate = await createDocumentRoute(
      makeRequest(`/api/projects/${projectA}/documents`, {
        method: "POST",
        body: { type: "lifecycle_type", title: "Lifecycle doc", content: "v1" },
      }),
      projectContext(projectA),
    );
    const doc = (await json(docCreate)).data as Record<string, unknown>;
    const builtInDocCreate = await createDocumentRoute(
      makeRequest(`/api/projects/${projectA}/documents`, {
        method: "POST",
        body: { type: "prd", title: "Built-in doc", content: "prd" },
      }),
      projectContext(projectA),
    );
    const builtInDoc = (await json(builtInDocCreate)).data as Record<string, unknown>;

    // Disable the type via REST.
    const disabledRes = await updateTypeRoute(
      makeRequest(`/api/projects/${projectA}/document-types/${lifecycleType.uuid}`, {
        method: "PATCH",
        body: { enabled: false },
      }),
      typeContext(projectA, lifecycleType.uuid as string),
    );
    expect(disabledRes.status).toBe(200);

    // Non-type update on a disabled-type document succeeds (REST & MCP), row/type unchanged.
    const restTitleUpdate = await updateDocumentRoute(
      makeRequest(`/api/documents/${doc.uuid}`, {
        method: "PATCH",
        body: { title: "Lifecycle doc renamed" },
      }),
      entityContext(doc.uuid as string),
    );
    expect(restTitleUpdate.status).toBe(200);
    const restTitleUpdated = (await json(restTitleUpdate)).data as Record<string, unknown>;
    expect(restTitleUpdated).toMatchObject({ title: "Lifecycle doc renamed", type: "lifecycle_type" });

    const restSameTypeUpdate = await updateDocumentRoute(
      makeRequest(`/api/documents/${doc.uuid}`, {
        method: "PATCH",
        body: { type: "lifecycle_type", title: "Lifecycle doc explicit same type" },
      }),
      entityContext(doc.uuid as string),
    );
    expect(restSameTypeUpdate.status).toBe(200);
    expect(((await json(restSameTypeUpdate)).data as Record<string, unknown>).type).toBe("lifecycle_type");

    const mcpTitleUpdate = await writerTools.chorus_pm_update_document.handler({
      documentUuid: doc.uuid,
      title: "Lifecycle doc renamed by MCP",
    });
    expect(mcpTitleUpdate.isError).toBeUndefined();

    // Changing a document's type to a disabled/deleted type is rejected (REST & MCP).
    const restChangeToDisabled = await updateDocumentRoute(
      makeRequest(`/api/documents/${builtInDoc.uuid}`, {
        method: "PATCH",
        body: { type: "lifecycle_type" },
      }),
      entityContext(builtInDoc.uuid as string),
    );
    expect(restChangeToDisabled.status).toBe(400);
    const restChangeBody = await json(restChangeToDisabled);
    expect(String((restChangeBody.error as { message: string }).message)).toContain("disabled; enable it in workspace Settings");

    const mcpChangeToDisabled = await writerTools.chorus_pm_update_document.handler({
      documentUuid: builtInDoc.uuid,
      type: "lifecycle_type",
    });
    expect(mcpChangeToDisabled.isError).toBe(true);
    expect(mcpChangeToDisabled.content[0].text).toContain("disabled; enable it in workspace Settings");

    // Proposal drafts: one custom type disabled, another deleted after drafting.
    const disabledDraftType = await createType("draft_disabled", "Draft Disabled");
    const deletedDraftType = await createType("draft_deleted", "Draft Deleted");
    const proposalUuid = await createProposalDraft();
    const firstDraft = parseToolJson(await writerTools.chorus_pm_add_document_draft.handler({
      proposalUuid,
      type: "draft_disabled",
      title: "Draft using disabled type",
      content: "a".repeat(120),
    }));
    const secondDraft = parseToolJson(await writerTools.chorus_pm_add_document_draft.handler({
      proposalUuid,
      type: "draft_deleted",
      title: "Draft using deleted type",
      content: "b".repeat(120),
    }));
    expect(firstDraft.draftUuid).toBeTruthy();
    expect(secondDraft.draftUuid).toBeTruthy();

    // Prepare an admin-MCP proposal draft before its custom type is disabled.
    const adminDraftType = await createType("admin_draft_disabled", "Admin Draft Disabled");
    const adminProposalUuid = await createProposalDraft();
    const adminTools2 = registerMcp(adminMcpAuth);
    parseToolJson(await adminTools2.chorus_pm_add_document_draft.handler({
      proposalUuid: adminProposalUuid,
      type: "admin_draft_disabled",
      title: "Admin draft with disabled type",
      content: "c".repeat(120),
    }));

    // Disable the draft type and delete the unused other.
    setAuth(editorAuth);
    expect((await updateTypeRoute(
      makeRequest(`/api/projects/${projectA}/document-types/${disabledDraftType.uuid}`, {
        method: "PATCH",
        body: { enabled: false },
      }),
      typeContext(projectA, disabledDraftType.uuid as string),
    )).status).toBe(200);
    expect((await updateTypeRoute(
      makeRequest(`/api/projects/${projectA}/document-types/${adminDraftType.uuid}`, {
        method: "PATCH",
        body: { enabled: false },
      }),
      typeContext(projectA, adminDraftType.uuid as string),
    )).status).toBe(200);
    expect((await deleteTypeRoute(
      makeRequest(`/api/projects/${projectA}/document-types/${deletedDraftType.uuid}`, { method: "DELETE" }),
      typeContext(projectA, deletedDraftType.uuid as string),
    )).status).toBe(200);

    // Non-type draft edits still work after the draft's type is disabled.
    const draftTitleUpdate = await writerTools.chorus_pm_update_document_draft.handler({
      proposalUuid,
      draftUuid: firstDraft.draftUuid,
      title: "Draft renamed after disable",
    });
    expect(draftTitleUpdate.isError).toBeUndefined();

    // Type changes on drafts to disabled/deleted types are rejected.
    const mcpDraftChange = await writerTools.chorus_pm_update_document_draft.handler({
      proposalUuid,
      draftUuid: firstDraft.draftUuid,
      type: "draft_deleted",
    });
    expect(mcpDraftChange.isError).toBe(true);
    expect(mcpDraftChange.content[0].text).toContain("disabled or not registered");

    // Approval revalidates every draft and fails with an actionable error naming both.
    await db.proposal.update({ where: { uuid: proposalUuid }, data: { status: "pending" } });
    setAuth(editorAuth);
    const approveResponse = await approveProposalRoute(
      makeRequest(`/api/proposals/${proposalUuid}/approve`, { method: "POST", body: {} }),
      entityContext(proposalUuid),
    );
    expect(approveResponse.status).toBe(400);
    const approveBody = await json(approveResponse);
    const approveError = approveBody.error as { code: string; message: string; details: { issues: Array<Record<string, unknown>> } };
    expect(approveError.code).toBe("VALIDATION_ERROR");
    expect(approveError.message).toContain("Proposal cannot be approved");
    expect(approveError.message).toContain("Draft renamed after disable");
    expect(approveError.message).toContain("Draft using deleted type");
    expect(approveError.message).toContain("disabled or not registered");
    expect(approveError.details.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ draftUuid: firstDraft.draftUuid, type: "draft_disabled" }),
      expect.objectContaining({ draftUuid: secondDraft.draftUuid, type: "draft_deleted" }),
    ]));
    const proposalAfter = await db.proposal.findUniqueOrThrow({ where: { uuid: proposalUuid } });
    expect(proposalAfter.status).toBe("pending");
    expect(await db.document.count({ where: { projectUuid: projectA } })).toBe(2);

    // A document whose custom type was deleted still supports non-type updates.
    setAuth(editorAuth);
    const deletedType = await createType("to_delete_doc_type", "Deleted Doc Type");
    const deletedTypeDocRes = await createDocumentRoute(
      makeRequest(`/api/projects/${projectA}/documents`, {
        method: "POST",
        body: { type: "to_delete_doc_type", title: "Doc of deleted type", content: "keep me" },
      }),
      projectContext(projectA),
    );
    const deletedTypeDoc = (await json(deletedTypeDocRes)).data as Record<string, unknown>;
    // Remove the document usage directly so the type row can be deleted, then re-point a doc row to simulate an existing doc.
    await db.document.delete({ where: { uuid: deletedTypeDoc.uuid as string } });
    expect((await deleteTypeRoute(
      makeRequest(`/api/projects/${projectA}/document-types/${deletedType.uuid}`, { method: "DELETE" }),
      typeContext(projectA, deletedType.uuid as string),
    )).status).toBe(200);
    const legacyDoc = await db.document.create({
      data: {
        companyUuid: companyA,
        projectUuid: projectA,
        type: "to_delete_doc_type",
        title: "Legacy doc of deleted type",
        content: "still editable",
        createdByUuid: editorUser,
      },
    });
    const legacyUpdate = await updateDocumentRoute(
      makeRequest(`/api/documents/${legacyDoc.uuid}`, {
        method: "PATCH",
        body: { title: "Legacy doc renamed after type delete" },
      }),
      entityContext(legacyDoc.uuid),
    );
    expect(legacyUpdate.status).toBe(200);
    const legacyUpdated = (await json(legacyUpdate)).data as Record<string, unknown>;
    expect(legacyUpdated).toMatchObject({ title: "Legacy doc renamed after type delete", type: "to_delete_doc_type" });

    const changeToDeleted = await updateDocumentRoute(
      makeRequest(`/api/documents/${builtInDoc.uuid}`, {
        method: "PATCH",
        body: { type: "to_delete_doc_type" },
      }),
      entityContext(builtInDoc.uuid as string),
    );
    expect(changeToDeleted.status).toBe(400);
    expect(String(((await json(changeToDeleted)).error as { message: string }).message)).toContain("not registered in workspace Settings");

    const mcpChangeToDeleted = await writerTools.chorus_pm_update_document.handler({
      documentUuid: builtInDoc.uuid,
      type: "to_delete_doc_type",
    });
    expect(mcpChangeToDeleted.isError).toBe(true);
    expect(mcpChangeToDeleted.content[0].text).toContain("not registered in workspace Settings");

    // Admin MCP approval path also surfaces the revalidation error (no materialization).
    await db.proposal.update({ where: { uuid: adminProposalUuid }, data: { status: "pending" } });
    let adminApproveError: unknown;
    try {
      await adminTools2.chorus_admin_approve_proposal.handler({ proposalUuid: adminProposalUuid });
    } catch (err) {
      adminApproveError = err;
    }
    expect(adminApproveError).toBeInstanceOf(Error);
    expect(String((adminApproveError as Error).message)).toContain("Proposal cannot be approved");
    expect(String((adminApproveError as Error).message)).toContain("Admin draft with disabled type");
  });

  it("shares types across projects, keeps cross-company isolation, and enforces viewer read-only (403 / permission gate)", async () => {
    installUiFetch();
    const writerTools = registerMcp(writerMcpAuth);
    const viewerWriterTools = registerMcp(viewerWriterMcpAuth);

    setAuth(editorAuth);
    const created = await createTypeRoute(
      makeRequest(`/api/projects/${projectA}/document-types`, {
        method: "POST",
        body: { key: "tenant_type", label: "Tenant Type", purpose: "Tenant scoped type" },
      }),
      projectContext(projectA),
    );
    expect(created.status).toBe(200);
    const createdType = ((await json(created)).data as { documentType: Record<string, unknown> }).documentType;
    const createdDoc = await createDocumentRoute(
      makeRequest(`/api/projects/${projectA}/documents`, {
        method: "POST",
        body: { type: "tenant_type", title: "Tenant doc", content: "private" },
      }),
      projectContext(projectA),
    );
    const tenantDoc = (await json(createdDoc)).data as Record<string, unknown>;

    // Cross-project: the compatibility routes resolve the same shared type.
    // Updating it through project B is intentional; deleting it is still blocked
    // because the document in project A uses the company-wide key.
    setAuth(editorAuth);
    expect((await getTypeRoute(
      makeRequest(`/api/projects/${projectB}/document-types/${createdType.uuid}`),
      typeContext(projectB, createdType.uuid as string),
    )).status).toBe(200);
    expect((await updateTypeRoute(
      makeRequest(`/api/projects/${projectB}/document-types/${createdType.uuid}`, {
        method: "PATCH",
        body: { label: "Shared Tenant Type" },
      }),
      typeContext(projectB, createdType.uuid as string),
    )).status).toBe(200);
    expect((await createTypeRoute(
      makeRequest(`/api/projects/${projectB}/document-types`, {
        method: "POST",
        body: { key: "tenant_type", label: "Duplicate", purpose: "Company-wide duplicate" },
      }),
      projectContext(projectB),
    )).status).toBe(409);
    const crossDelete = await deleteTypeRoute(
      makeRequest(`/api/projects/${projectB}/document-types/${createdType.uuid}`, { method: "DELETE" }),
      typeContext(projectB, createdType.uuid as string),
    );
    expect(crossDelete.status).toBe(409);
    expect(((await json(crossDelete)).error as { details: { usageCount: number } }).details.usageCount).toBe(1);

    const mcpCrossList = parseToolJson(await writerTools.chorus_get_document_types.handler({ projectUuid: projectB }));
    expect((mcpCrossList.documentTypes as Array<Record<string, unknown>>).some((type) => type.key === "tenant_type")).toBe(true);
    const mcpCrossUpdate = await writerTools.chorus_pm_update_document_type.handler({
      projectUuid: projectB,
      typeUuid: createdType.uuid,
      label: "Shared Tenant Type MCP",
    });
    expect(mcpCrossUpdate.isError).toBeUndefined();
    const mcpCrossDelete = await writerTools.chorus_pm_delete_document_type.handler({
      projectUuid: projectB,
      typeUuid: createdType.uuid,
    });
    expect(mcpCrossDelete.isError).toBe(true);
    expect(mcpCrossDelete.content[0].text).toContain("used by 1 document");

    // Cross-company: foreign company user cannot read/create project A types through REST.
    setAuth(otherAuth);
    expect((await listTypesRoute(
      makeRequest(`/api/projects/${projectA}/document-types`),
      projectContext(projectA),
    )).status).toBe(404);
    expect((await createTypeRoute(
      makeRequest(`/api/projects/${projectA}/document-types`, {
        method: "POST",
        body: { key: "foreign_type", label: "Foreign", purpose: "Not allowed" },
      }),
      projectContext(projectA),
    )).status).toBe(404);
    expect((await updateTypeRoute(
      makeRequest(`/api/projects/${projectA}/document-types/${createdType.uuid}`, {
        method: "PATCH",
        body: { enabled: false },
      }),
      typeContext(projectA, createdType.uuid as string),
    )).status).toBe(404);

    // Cross-company MCP: project lookup is company-scoped.
    const mcpForeignList = await writerTools.chorus_get_document_types.handler({ projectUuid: projectForeign });
    expect(mcpForeignList.isError).toBe(true);
    expect(mcpForeignList.content[0].text).toBe("Project not found");
    const mcpForeignCreate = await writerTools.chorus_pm_create_document_type.handler({
      projectUuid: projectForeign,
      key: "foreign_type",
      label: "Foreign",
      purpose: "Not allowed",
    });
    expect(mcpForeignCreate.isError).toBe(true);
    expect(mcpForeignCreate.content[0].text).toBe("Project not found");

    // Viewer role: REST read allowed, all mutations 403 (types and documents).
    setAuth(viewerAuth);
    expect((await listTypesRoute(
      makeRequest(`/api/projects/${projectA}/document-types`),
      projectContext(projectA),
    )).status).toBe(200);
    expect((await createTypeRoute(
      makeRequest(`/api/projects/${projectA}/document-types`, {
        method: "POST",
        body: { key: "viewer_new", label: "Viewer New", purpose: "Denied" },
      }),
      projectContext(projectA),
    )).status).toBe(403);
    expect((await updateTypeRoute(
      makeRequest(`/api/projects/${projectA}/document-types/${createdType.uuid}`, {
        method: "PATCH",
        body: { enabled: false },
      }),
      typeContext(projectA, createdType.uuid as string),
    )).status).toBe(403);
    expect((await deleteTypeRoute(
      makeRequest(`/api/projects/${projectA}/document-types/${createdType.uuid}`, { method: "DELETE" }),
      typeContext(projectA, createdType.uuid as string),
    )).status).toBe(403);
    expect((await createDocumentRoute(
      makeRequest(`/api/projects/${projectA}/documents`, {
        method: "POST",
        body: { type: "tenant_type", title: "Viewer doc", content: "denied" },
      }),
      projectContext(projectA),
    )).status).toBe(403);
    expect((await updateDocumentRoute(
      makeRequest(`/api/documents/${tenantDoc.uuid}`, {
        method: "PATCH",
        body: { title: "Viewer rename" },
      }),
      entityContext(tenantDoc.uuid as string),
    )).status).toBe(403);

    // Viewer-role MCP agent with document:write is stopped by the central project access gate.
    for (const toolName of [
      "chorus_pm_create_document_type",
      "chorus_pm_update_document_type",
      "chorus_pm_delete_document_type",
    ]) {
      const params = toolName === "chorus_pm_create_document_type"
        ? { projectUuid: projectA, key: "viewer_mcp", label: "Viewer MCP", purpose: "Denied" }
        : { projectUuid: projectA, typeUuid: createdType.uuid, ...(toolName === "chorus_pm_update_document_type" ? { enabled: false } : {}) };
      const result = await viewerWriterTools[toolName].handler(params);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("Insufficient project access");
    }
    const viewerCreateDoc = await viewerWriterTools.chorus_pm_create_document.handler({
      projectUuid: projectA,
      type: "tenant_type",
      title: "Viewer MCP doc",
    });
    expect(viewerCreateDoc.isError).toBe(true);
    expect(viewerCreateDoc.content[0].text).toContain("Insufficient project access");

    // An agent with only document:read still sees discovery but not management tools.
    const readOnlyAgentTools = registerMcp({
      ...writerMcpAuth,
      permissions: ["document:read", "project:read"],
    });
    expect(readOnlyAgentTools.chorus_get_document_types).toBeDefined();
    expect(readOnlyAgentTools.chorus_pm_create_document_type).toBeUndefined();
    expect(readOnlyAgentTools.chorus_pm_update_document_type).toBeUndefined();
    expect(readOnlyAgentTools.chorus_pm_delete_document_type).toBeUndefined();
  });

  it("keeps built-ins, report restrictions, legacy documents and built-in-only W1 rules unchanged", async () => {
    installUiFetch();
    const writerTools = registerMcp(writerMcpAuth);

    // Built-in catalog is fixed and complete (report is not a stored/writable built-in row).
    setAuth(editorAuth);
    const listRes = await listTypesRoute(
      makeRequest(`/api/projects/${projectA}/document-types`),
      projectContext(projectA),
    );
    const listed = ((await json(listRes)).data as { documentTypes: Array<Record<string, unknown>> }).documentTypes;
    expect(listed.map((type) => type.key)).toEqual([
      "prd",
      "spec",
      "tech_design",
      "adr",
      "guide",
      "design",
      "note",
      "other",
    ]);
    expect(listed.every((type) => type.builtIn === true && type.enabled === true && type.uuid === null)).toBe(true);

    // Reserved built-in/system keys are rejected via REST and MCP.
    for (const key of ["prd", "report", "tech_design"]) {
      setAuth(editorAuth);
      const res = await createTypeRoute(
        makeRequest(`/api/projects/${projectA}/document-types`, {
          method: "POST",
          body: { key, label: "Reserved", purpose: "Should fail" },
        }),
        projectContext(projectA),
      );
      expect(res.status).toBe(400);
      const body = await json(res);
      expect((body.error as { code: string; details: { reason?: string } }).details.reason).toBe("reserved");
    }
    const mcpReserved = await writerTools.chorus_pm_create_document_type.handler({
      projectUuid: projectA,
      key: "report",
      label: "Reserved",
      purpose: "Should fail",
    });
    expect(mcpReserved.isError).toBe(true);
    expect(mcpReserved.content[0].text).toContain("reserved for a built-in or system type");

    // Built-ins cannot be updated/deleted as registry rows.
    expect((await updateTypeRoute(
      makeRequest(`/api/projects/${projectA}/document-types/prd`, { method: "PATCH", body: { label: "Nope" } }),
      typeContext(projectA, "prd"),
    )).status).toBe(404);
    expect((await deleteTypeRoute(
      makeRequest(`/api/projects/${projectA}/document-types/prd`, { method: "DELETE" }),
      typeContext(projectA, "prd"),
    )).status).toBe(404);
    const mcpBuiltInDelete = await writerTools.chorus_pm_delete_document_type.handler({
      projectUuid: projectA,
      typeUuid: "prd",
    });
    expect(mcpBuiltInDelete.isError).toBe(true);
    expect(mcpBuiltInDelete.content[0].text).toContain("Document type not found");

    // Built-in document creation works; report is rejected on normal writes but accepted on the dedicated report path and as filter.
    const prdRes = await createDocumentRoute(
      makeRequest(`/api/projects/${projectA}/documents`, {
        method: "POST",
        body: { type: "prd", title: "Normal PRD", content: "prd body" },
      }),
      projectContext(projectA),
    );
    expect(prdRes.status).toBe(200);
    const reportWriteRes = await createDocumentRoute(
      makeRequest(`/api/projects/${projectA}/documents`, {
        method: "POST",
        body: { type: "report", title: "Normal report", content: "denied" },
      }),
      projectContext(projectA),
    );
    expect(reportWriteRes.status).toBe(400);
    expect(String(((await json(reportWriteRes)).error as { message: string }).message)).toContain("system-authored");

    const mcpReportWrite = await writerTools.chorus_pm_create_document.handler({
      projectUuid: projectA,
      type: "report",
      title: "Normal report",
    });
    expect(mcpReportWrite.isError).toBe(true);
    expect(mcpReportWrite.content[0].text).toContain("system-authored");

    const systemReport = await documentService.createSystemReportDocument({
      companyUuid: companyA,
      projectUuid: projectA,
      title: "System completion report",
      content: "report body",
      createdByUuid: editorUser,
      createdByType: "user",
    });
    expect(systemReport.type).toBe("report");

    const mcpFilterReport = await writerTools.chorus_get_documents.handler({
      projectUuid: projectA,
      type: "report",
    });
    expect(mcpFilterReport.isError).toBeUndefined();
    expect(parseToolJson(mcpFilterReport).total).toBe(1);

    // Existing/legacy documents with arbitrary old types stay readable and editable (title changes),
    // and explicit unchanged-type edits are allowed without a registry row.
    const legacyDoc = await db.document.create({
      data: {
        companyUuid: companyA,
        projectUuid: projectA,
        type: "legacy_unknown_type",
        title: "Legacy doc",
        content: "old type",
        createdByUuid: editorUser,
      },
    });
    const legacyGet = await getDocumentRoute(
      makeRequest(`/api/documents/${legacyDoc.uuid}`),
      entityContext(legacyDoc.uuid),
    );
    expect(legacyGet.status).toBe(200);
    expect(((await json(legacyGet)).data as Record<string, unknown>)).toMatchObject({
      type: "legacy_unknown_type",
      title: "Legacy doc",
    });
    const legacyTitlePatch = await updateDocumentRoute(
      makeRequest(`/api/documents/${legacyDoc.uuid}`, {
        method: "PATCH",
        body: { title: "Legacy doc edited" },
      }),
      entityContext(legacyDoc.uuid),
    );
    expect(legacyTitlePatch.status).toBe(200);
    const legacySameTypePatch = await updateDocumentRoute(
      makeRequest(`/api/documents/${legacyDoc.uuid}`, {
        method: "PATCH",
        body: { type: "legacy_unknown_type", title: "Legacy doc same type" },
      }),
      entityContext(legacyDoc.uuid),
    );
    expect(legacySameTypePatch.status).toBe(200);
    expect(((await json(legacySameTypePatch)).data as Record<string, unknown>).type).toBe("legacy_unknown_type");
    const legacyUiPresentation = resolveDocumentTypePresentation("legacy_unknown_type", []);
    expect(legacyUiPresentation).toMatchObject({ fallback: true, labelKey: "documents.typeOther" });

    // W1 tech_design warning stays built-in-only: a custom draft type does not satisfy it.
    const proposalUuid = await createProposalDraft();
    const customTypeRes = await createTypeRoute(
      makeRequest(`/api/projects/${projectA}/document-types`, {
        method: "POST",
        body: { key: "custom_w1", label: "Custom W1", purpose: "Not tech_design" },
      }),
      projectContext(projectA),
    );
    expect(customTypeRes.status).toBe(200);
    await proposalService.addDocumentDraft(proposalUuid, companyA, {
      type: "custom_w1",
      title: "Custom draft",
      content: "w".repeat(120),
    });
    await proposalService.addTaskDraft(proposalUuid, companyA, {
      title: "Task",
      description: "Task description",
      acceptanceCriteriaItems: [{ description: "Works", required: true }],
    });
    const validation = await proposalService.validateProposal(companyA, proposalUuid);
    expect(validation.issues.some((issue) => issue.id === "W1")).toBe(true);
    expect(validation.issues.some((issue) => issue.id === "E-DOC-DRAFT-TYPE")).toBe(false);

    // Built-in tech_design draft satisfies W1.
    const secondProposalUuid = await createProposalDraft();
    await proposalService.addDocumentDraft(secondProposalUuid, companyA, {
      type: "tech_design",
      title: "Tech design draft",
      content: "t".repeat(120),
    });
    await proposalService.addTaskDraft(secondProposalUuid, companyA, {
      title: "Task",
      description: "Task description",
      acceptanceCriteriaItems: [{ description: "Works", required: true }],
    });
    const secondValidation = await proposalService.validateProposal(companyA, secondProposalUuid);
    expect(secondValidation.issues.some((issue) => issue.id === "W1")).toBe(false);
  });
});
