import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import type { AuthContext } from "@/types/auth";
import { ApiError } from "@/lib/api-handler";

vi.mock("@/lib/logger", () => {
  const silent = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child: vi.fn() };
  silent.child.mockReturnValue(silent);
  return { default: silent, createRequestLogger: () => silent };
});

const authState = vi.hoisted(() => ({ current: null as AuthContext | null }));
const accessState = vi.hoisted(() => ({
  exists: true,
  level: "editor" as "none" | "viewer" | "editor" | "admin",
}));

vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    getAuthContext: vi.fn(async () => (authState.current ? { ...authState.current } : null)),
  };
});

vi.mock("@/services/project-access.service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/project-access.service")>();
  const rank: Record<string, number> = { none: 0, viewer: 1, editor: 2, admin: 3 };
  return {
    ...actual,
    requireProjectAccess: vi.fn(async (auth: AuthContext, projectUuid: string, min: string) => {
      if (!accessState.exists) throw new actual.ProjectNotFoundError("project");
      if (rank[accessState.level] < rank[min]) throw new actual.ProjectAccessDeniedError();
      return {
        uuid: projectUuid,
        companyUuid: auth.companyUuid,
        visibility: "public",
        accessLevel: accessState.level,
      };
    }),
  };
});

const svc = vi.hoisted(() => ({
  listEffective: vi.fn(),
  listManaged: vi.fn(),
  create: vi.fn(),
  get: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
}));

vi.mock("@/services/document-type.service", () => ({
  listEffectiveDocumentTypes: svc.listEffective,
  listManagedDocumentTypes: svc.listManaged,
  createDocumentType: svc.create,
  getDocumentTypeByUuid: svc.get,
  updateDocumentType: svc.update,
  deleteDocumentType: svc.remove,
}));

import { GET as listTypes, POST as createType } from "@/app/api/projects/[uuid]/document-types/route";
import {
  GET as getType,
  PATCH as updateType,
  DELETE as deleteType,
} from "@/app/api/projects/[uuid]/document-types/[typeUuid]/route";

const companyUuid = "company-0000-0000-0000-000000000001";
const projectUuid = "project-0000-0000-0000-000000000001";
const typeUuid = "11111111-1111-4111-8111-111111111111";

const user = (): AuthContext => ({ type: "user", companyUuid, actorUuid: "user-1" });
const agent = (permissions: string[]): AuthContext =>
  ({
    type: "agent",
    companyUuid,
    actorUuid: "agent-1",
    permissions,
  }) as AuthContext;

const sampleDto = {
  uuid: typeUuid,
  key: "integration_requirements",
  label: "Integration Requirements",
  purpose: "Requirements for external integrations.",
  color: "#123456",
  icon: "Plug",
  sortOrder: 2,
  enabled: true,
  builtIn: false,
  createdAt: "2026-12-18T09:00:00.000Z",
  updatedAt: "2026-12-18T09:00:00.000Z",
};

function makeRequest(url: string, init?: { method?: string; body?: unknown }): NextRequest {
  return new NextRequest(new URL(url, "http://localhost:3000"), {
    method: init?.method ?? "GET",
    ...(init?.body !== undefined
      ? { body: JSON.stringify(init.body), headers: { "content-type": "application/json" } }
      : {}),
  });
}

function makeContext(uuid = projectUuid) {
  return { params: Promise.resolve({ uuid }) };
}

function makeTypeContext(uuid = projectUuid, nestedTypeUuid = typeUuid) {
  return { params: Promise.resolve({ uuid, typeUuid: nestedTypeUuid }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  authState.current = user();
  accessState.exists = true;
  accessState.level = "editor";
  svc.listEffective.mockResolvedValue([{ ...sampleDto, uuid: "builtin", builtIn: true }]);
  svc.listManaged.mockResolvedValue([sampleDto]);
  svc.create.mockResolvedValue(sampleDto);
  svc.get.mockResolvedValue(sampleDto);
  svc.update.mockResolvedValue({ ...sampleDto, label: "Updated" });
  svc.remove.mockResolvedValue({ deleted: true, uuid: typeUuid, key: sampleDto.key });
});

// ===== LIST =====
describe("GET /api/projects/[uuid]/document-types", () => {
  it("returns 401 when unauthenticated", async () => {
    authState.current = null;
    const res = await listTypes(makeRequest(`/api/projects/${projectUuid}/document-types`), makeContext());
    expect(res.status).toBe(401);
    expect(svc.listEffective).not.toHaveBeenCalled();
  });

  it("returns 403 when an agent lacks document:read", async () => {
    authState.current = agent(["document:write"]);
    const res = await listTypes(makeRequest(`/api/projects/${projectUuid}/document-types`), makeContext());
    expect(res.status).toBe(403);
    expect(svc.listEffective).not.toHaveBeenCalled();
  });

  it("returns 404 when the project is not accessible", async () => {
    accessState.exists = false;
    const res = await listTypes(makeRequest(`/api/projects/${projectUuid}/document-types`), makeContext());
    expect(res.status).toBe(404);
    expect(svc.listEffective).not.toHaveBeenCalled();
  });

  it("returns the effective catalog to viewers", async () => {
    accessState.level = "viewer";
    authState.current = agent(["document:read"]);
    const res = await listTypes(makeRequest(`/api/projects/${projectUuid}/document-types`), makeContext());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ success: true, data: { documentTypes: [{ builtIn: true }] } });
    expect(svc.listEffective).toHaveBeenCalledWith(companyUuid, projectUuid);
    expect(svc.listManaged).not.toHaveBeenCalled();
  });

  it("returns the management catalog when includeDisabled=true", async () => {
    authState.current = agent(["document:read"]);
    const res = await listTypes(
      makeRequest(`/api/projects/${projectUuid}/document-types?includeDisabled=true`),
      makeContext(),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.documentTypes).toEqual([sampleDto]);
    expect(svc.listManaged).toHaveBeenCalledWith(companyUuid, projectUuid);
  });
});

// ===== CREATE =====
describe("POST /api/projects/[uuid]/document-types", () => {
  const payload = {
    key: "integration_requirements",
    label: "Integration Requirements",
    purpose: "Requirements for external integrations.",
    color: "#123456",
    icon: "Plug",
    sortOrder: 2,
  };

  it("requires authentication", async () => {
    authState.current = null;
    const res = await createType(
      makeRequest(`/api/projects/${projectUuid}/document-types`, { method: "POST", body: payload }),
      makeContext(),
    );
    expect(res.status).toBe(401);
  });

  it("rejects agents lacking document:write", async () => {
    authState.current = agent(["document:read"]);
    const res = await createType(
      makeRequest(`/api/projects/${projectUuid}/document-types`, { method: "POST", body: payload }),
      makeContext(),
    );
    expect(res.status).toBe(403);
    expect(svc.create).not.toHaveBeenCalled();
  });

  it("rejects viewers (403) even with write permission", async () => {
    accessState.level = "viewer";
    authState.current = agent(["document:read", "document:write"]);
    const res = await createType(
      makeRequest(`/api/projects/${projectUuid}/document-types`, { method: "POST", body: payload }),
      makeContext(),
    );
    expect(res.status).toBe(403);
    expect(svc.create).not.toHaveBeenCalled();
  });

  it("creates a custom type for an editor agent", async () => {
    authState.current = agent(["document:read", "document:write"]);
    const res = await createType(
      makeRequest(`/api/projects/${projectUuid}/document-types`, { method: "POST", body: payload }),
      makeContext(),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ success: true, data: { documentType: sampleDto } });
    expect(svc.create).toHaveBeenCalledWith({
      companyUuid,
      projectUuid,
      key: "integration_requirements",
      label: "Integration Requirements",
      purpose: "Requirements for external integrations.",
      color: "#123456",
      icon: "Plug",
      sortOrder: 2,
      enabled: undefined,
      actorUuid: "agent-1",
    });
  });

  it("creates a custom type for an editor user", async () => {
    const res = await createType(
      makeRequest(`/api/projects/${projectUuid}/document-types`, { method: "POST", body: payload }),
      makeContext(),
    );
    expect(res.status).toBe(200);
    expect(svc.create).toHaveBeenCalledWith(expect.objectContaining({ actorUuid: "user-1" }));
  });

  it("surfaces validation errors from the service as 400 with details", async () => {
    svc.create.mockRejectedValue(
      new ApiError("VALIDATION_ERROR", "Document type key 'prd' is reserved", 400, {
        field: "key",
        reason: "reserved",
      }),
    );
    const res = await createType(
      makeRequest(`/api/projects/${projectUuid}/document-types`, {
        method: "POST",
        body: { ...payload, key: "prd" },
      }),
      makeContext(),
    );
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body).toMatchObject({
      success: false,
      error: { code: "VALIDATION_ERROR", details: { field: "key", reason: "reserved" } },
    });
  });

  it("surfaces duplicate-key conflicts as 409", async () => {
    svc.create.mockRejectedValue(new ApiError("CONFLICT", "Document type key already exists", 409));
    const res = await createType(
      makeRequest(`/api/projects/${projectUuid}/document-types`, { method: "POST", body: payload }),
      makeContext(),
    );
    expect(res.status).toBe(409);
  });
});

// ===== GET single =====
describe("GET /api/projects/[uuid]/document-types/[typeUuid]", () => {
  it("returns a custom type scoped to company + project", async () => {
    accessState.level = "viewer";
    authState.current = agent(["document:read"]);
    const res = await getType(
      makeRequest(`/api/projects/${projectUuid}/document-types/${typeUuid}`),
      makeTypeContext(),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.documentType).toEqual(sampleDto);
    expect(svc.get).toHaveBeenCalledWith(companyUuid, projectUuid, typeUuid);
  });

  it("returns 404 for missing or cross-tenant / cross-project rows", async () => {
    svc.get.mockResolvedValue(null);
    const res = await getType(
      makeRequest(`/api/projects/${projectUuid}/document-types/${typeUuid}`),
      makeTypeContext(),
    );
    expect(res.status).toBe(404);
  });
});

// ===== UPDATE =====
describe("PATCH /api/projects/[uuid]/document-types/[typeUuid]", () => {
  it("rejects viewers", async () => {
    accessState.level = "viewer";
    const res = await updateType(
      makeRequest(`/api/projects/${projectUuid}/document-types/${typeUuid}`, {
        method: "PATCH",
        body: { label: "Updated" },
      }),
      makeTypeContext(),
    );
    expect(res.status).toBe(403);
    expect(svc.update).not.toHaveBeenCalled();
  });

  it("rejects agents without document:write", async () => {
    authState.current = agent(["document:read"]);
    const res = await updateType(
      makeRequest(`/api/projects/${projectUuid}/document-types/${typeUuid}`, {
        method: "PATCH",
        body: { enabled: false },
      }),
      makeTypeContext(),
    );
    expect(res.status).toBe(403);
    expect(svc.update).not.toHaveBeenCalled();
  });

  it("updates label, purpose, metadata, order and enabled state", async () => {
    authState.current = agent(["document:read", "document:write"]);
    const res = await updateType(
      makeRequest(`/api/projects/${projectUuid}/document-types/${typeUuid}`, {
        method: "PATCH",
        body: { label: "Updated", sortOrder: 4, enabled: false },
      }),
      makeTypeContext(),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.documentType).toMatchObject({ label: "Updated" });
    expect(svc.update).toHaveBeenCalledWith({
      companyUuid,
      projectUuid,
      typeUuid,
      key: undefined,
      label: "Updated",
      purpose: undefined,
      color: undefined,
      icon: undefined,
      sortOrder: 4,
      enabled: false,
      actorUuid: "agent-1",
    });
  });

  it("maps service NOT_FOUND (built-in or cross-project UUID) to 404", async () => {
    svc.update.mockRejectedValue(new ApiError("NOT_FOUND", "Document type not found", 404));
    const res = await updateType(
      makeRequest(`/api/projects/${projectUuid}/document-types/${typeUuid}`, {
        method: "PATCH",
        body: { label: "Updated" },
      }),
      makeTypeContext(),
    );
    expect(res.status).toBe(404);
  });
});

// ===== DELETE =====
describe("DELETE /api/projects/[uuid]/document-types/[typeUuid]", () => {
  it("rejects viewers", async () => {
    accessState.level = "viewer";
    const res = await deleteType(
      makeRequest(`/api/projects/${projectUuid}/document-types/${typeUuid}`, { method: "DELETE" }),
      makeTypeContext(),
    );
    expect(res.status).toBe(403);
    expect(svc.remove).not.toHaveBeenCalled();
  });

  it("deletes an unused custom type", async () => {
    const res = await deleteType(
      makeRequest(`/api/projects/${projectUuid}/document-types/${typeUuid}`, { method: "DELETE" }),
      makeTypeContext(),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data).toEqual({ deleted: true, uuid: typeUuid, key: sampleDto.key });
    expect(svc.remove).toHaveBeenCalledWith({ companyUuid, projectUuid, typeUuid });
  });

  it("returns 409 with usageCount and a disable hint when the type is in use", async () => {
    svc.remove.mockRejectedValue(
      new ApiError("CONFLICT", "Document type is used by 2 documents; disable it instead of deleting", 409, {
        usageCount: 2,
        hint: "Disable this document type instead of deleting it.",
      }),
    );
    const res = await deleteType(
      makeRequest(`/api/projects/${projectUuid}/document-types/${typeUuid}`, { method: "DELETE" }),
      makeTypeContext(),
    );
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body).toMatchObject({
      success: false,
      error: {
        code: "CONFLICT",
        details: { usageCount: 2, hint: expect.stringMatching(/disable/i) },
      },
    });
  });
});
