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

vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    getAuthContext: vi.fn(async () => (authState.current ? { ...authState.current } : null)),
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

import { GET as listTypes, POST as createType } from "@/app/api/document-types/route";
import {
  GET as getType,
  PATCH as updateType,
  DELETE as deleteType,
} from "@/app/api/document-types/[typeUuid]/route";

const companyUuid = "company-0000-0000-0000-000000000001";
const typeUuid = "11111111-1111-4111-8111-111111111111";

const user = (): AuthContext => ({ type: "user", companyUuid, actorUuid: "user-1" });
const agent = (permissions: string[]): AuthContext =>
  ({ type: "agent", companyUuid, actorUuid: "agent-1", permissions }) as AuthContext;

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

function makeTypeContext(nestedTypeUuid = typeUuid) {
  return { params: Promise.resolve({ typeUuid: nestedTypeUuid }) };
}

function makeListContext() {
  return { params: Promise.resolve({}) };
}

beforeEach(() => {
  vi.clearAllMocks();
  authState.current = user();
  svc.listEffective.mockResolvedValue([{ ...sampleDto, uuid: null, builtIn: true }]);
  svc.listManaged.mockResolvedValue([sampleDto]);
  svc.create.mockResolvedValue(sampleDto);
  svc.get.mockResolvedValue(sampleDto);
  svc.update.mockResolvedValue({ ...sampleDto, label: "Updated" });
  svc.remove.mockResolvedValue({ deleted: true, uuid: typeUuid, key: sampleDto.key });
});

describe("GET /api/document-types", () => {
  it("requires authentication", async () => {
    authState.current = null;
    const res = await listTypes(makeRequest("/api/document-types"), makeListContext());
    expect(res.status).toBe(401);
  });

  it("rejects agents without document:read", async () => {
    authState.current = agent(["document:write"]);
    const res = await listTypes(makeRequest("/api/document-types"), makeListContext());
    expect(res.status).toBe(403);
  });

  it("returns the shared effective catalog", async () => {
    authState.current = agent(["document:read"]);
    const res = await listTypes(makeRequest("/api/document-types"), makeListContext());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.documentTypes).toEqual([{ ...sampleDto, uuid: null, builtIn: true }]);
    expect(svc.listEffective).toHaveBeenCalledWith(companyUuid);
  });

  it("returns the shared management catalog when includeDisabled=true", async () => {
    const res = await listTypes(makeRequest("/api/document-types?includeDisabled=true"), makeListContext());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.documentTypes).toEqual([sampleDto]);
    expect(svc.listManaged).toHaveBeenCalledWith(companyUuid);
  });
});

describe("POST /api/document-types", () => {
  const payload = {
    key: "integration_requirements",
    label: "Integration Requirements",
    purpose: "Requirements for external integrations.",
    color: "#123456",
    icon: "Plug",
    sortOrder: 2,
  };

  it("rejects agents without document:write", async () => {
    authState.current = agent(["document:read"]);
    const res = await createType(makeRequest("/api/document-types", { method: "POST", body: payload }), makeListContext());
    expect(res.status).toBe(403);
    expect(svc.create).not.toHaveBeenCalled();
  });

  it("creates a shared type for a permitted agent", async () => {
    authState.current = agent(["document:read", "document:write"]);
    const res = await createType(makeRequest("/api/document-types", { method: "POST", body: payload }), makeListContext());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.documentType).toEqual(sampleDto);
    expect(svc.create).toHaveBeenCalledWith({
      companyUuid,
      key: payload.key,
      label: payload.label,
      purpose: payload.purpose,
      color: payload.color,
      icon: payload.icon,
      sortOrder: payload.sortOrder,
      enabled: undefined,
      actorUuid: "agent-1",
    });
  });

  it("creates a shared type for a user and surfaces service conflicts", async () => {
    const ok = await createType(makeRequest("/api/document-types", { method: "POST", body: payload }), makeListContext());
    expect(ok.status).toBe(200);
    expect(svc.create).toHaveBeenCalledWith(expect.objectContaining({ actorUuid: "user-1" }));

    svc.create.mockRejectedValue(new ApiError("CONFLICT", "Document type key already exists", 409));
    const conflict = await createType(makeRequest("/api/document-types", { method: "POST", body: payload }), makeListContext());
    expect(conflict.status).toBe(409);
  });
});

describe("GET /api/document-types/[typeUuid]", () => {
  it("returns the shared type without requiring a project scope", async () => {
    authState.current = agent(["document:read"]);
    const res = await getType(makeRequest(`/api/document-types/${typeUuid}`), makeTypeContext());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.documentType).toEqual(sampleDto);
    expect(svc.get).toHaveBeenCalledWith(companyUuid, undefined, typeUuid);
  });

  it("returns 404 when the type is absent", async () => {
    svc.get.mockResolvedValue(null);
    const res = await getType(makeRequest(`/api/document-types/${typeUuid}`), makeTypeContext());
    expect(res.status).toBe(404);
  });
});

describe("PATCH /api/document-types/[typeUuid]", () => {
  it("rejects agents without document:write", async () => {
    authState.current = agent(["document:read"]);
    const res = await updateType(
      makeRequest(`/api/document-types/${typeUuid}`, { method: "PATCH", body: { enabled: false } }),
      makeTypeContext(),
    );
    expect(res.status).toBe(403);
    expect(svc.update).not.toHaveBeenCalled();
  });

  it("updates the shared type", async () => {
    authState.current = agent(["document:read", "document:write"]);
    const res = await updateType(
      makeRequest(`/api/document-types/${typeUuid}`, {
        method: "PATCH",
        body: { label: "Updated", sortOrder: 4, enabled: false },
      }),
      makeTypeContext(),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.documentType.label).toBe("Updated");
    expect(svc.update).toHaveBeenCalledWith({
      companyUuid,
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
});

describe("DELETE /api/document-types/[typeUuid]", () => {
  it("deletes an unused shared type", async () => {
    const res = await deleteType(
      makeRequest(`/api/document-types/${typeUuid}`, { method: "DELETE" }),
      makeTypeContext(),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data).toEqual({ deleted: true, uuid: typeUuid, key: sampleDto.key });
    expect(svc.remove).toHaveBeenCalledWith({ companyUuid, typeUuid });
  });

  it("returns 409 with usageCount when documents in any project use the type", async () => {
    svc.remove.mockRejectedValue(
      new ApiError("CONFLICT", "Document type is used by 2 documents; disable it instead of deleting", 409, {
        usageCount: 2,
        hint: "Disable this document type instead of deleting it.",
      }),
    );
    const res = await deleteType(
      makeRequest(`/api/document-types/${typeUuid}`, { method: "DELETE" }),
      makeTypeContext(),
    );
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.error.details).toMatchObject({ usageCount: 2 });
  });
});
