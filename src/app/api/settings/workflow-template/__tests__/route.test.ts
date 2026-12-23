import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import type { AuthContext } from "@/types/auth";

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
  getDetail: vi.fn(),
  update: vi.fn(),
  archive: vi.fn(),
  remove: vi.fn(),
  TemplateStatusInUseError: class extends Error {
    code = "status_in_use";
    statusUuid: string;
    statusKey: string;
    usageCount: number;
    projectCount: number;
    constructor(statusUuid: string, statusKey: string, usageCount: number, projectCount: number) {
      super("in use");
      this.name = "TemplateStatusInUseError";
      this.statusUuid = statusUuid;
      this.statusKey = statusKey;
      this.usageCount = usageCount;
      this.projectCount = projectCount;
    }
  },
}));

vi.mock("@/services/workflow-template.service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/workflow-template.service")>();
  return {
    ...actual,
    getCompanyDefaultTemplateDetail: svc.getDetail,
    updateCompanyDefaultTemplate: svc.update,
    archiveTemplateStatus: svc.archive,
    deleteTemplateStatus: svc.remove,
  };
});

import { GET as getTemplate, PUT as putTemplate } from "@/app/api/settings/workflow-template/route";
import { DELETE as deleteStatus } from "@/app/api/settings/workflow-template/statuses/[statusUuid]/route";
import { POST as archiveStatus } from "@/app/api/settings/workflow-template/statuses/[statusUuid]/archive/route";
import { TemplateStatusInUseError } from "@/services/workflow-template.service";
import { WorkflowValidationError } from "@/services/workflow.service";

const companyUuid = "company-0000-0000-0000-000000000001";
const statusUuid = "11111111-1111-4111-8111-111111111111";

const user = (workspaceAdmin = true): AuthContext =>
  ({ type: "user", companyUuid, actorUuid: "user-1", workspaceAdmin }) as AuthContext;
const agent = (permissions: string[]): AuthContext =>
  ({ type: "agent", companyUuid, actorUuid: "agent-1", permissions }) as AuthContext;

const detail = {
  template: { uuid: "tpl", name: "Default Workflow", description: null, isDefault: true, revision: 3 },
  statuses: [],
  transitions: [],
};

function makeRequest(url: string, init?: { method?: string; body?: unknown }): NextRequest {
  return new NextRequest(new URL(url, "http://localhost:3000"), {
    method: init?.method ?? "GET",
    ...(init?.body !== undefined
      ? { body: JSON.stringify(init.body), headers: { "content-type": "application/json" } }
      : {}),
  });
}

function makeMalformedJsonRequest(url: string, method: "POST" | "DELETE"): NextRequest {
  return new NextRequest(new URL(url, "http://localhost:3000"), {
    method,
    body: "{",
    headers: { "content-type": "application/json" },
  });
}

function makeStatusContext(uuid = statusUuid) {
  return { params: Promise.resolve({ statusUuid: uuid }) };
}

function makeContext() {
  return { params: Promise.resolve({}) };
}

beforeEach(() => {
  vi.clearAllMocks();
  authState.current = user();
  svc.getDetail.mockResolvedValue(detail);
  svc.update.mockResolvedValue({ ...detail, migrations: [] });
  svc.archive.mockResolvedValue({ status: { uuid: statusUuid, archivedAt: new Date().toISOString() }, template: detail.template, migration: null });
  svc.remove.mockResolvedValue({ deleted: true, template: detail.template, migration: null });
});

describe("GET /api/settings/workflow-template", () => {
  it("requires authentication", async () => {
    authState.current = null;
    const res = await getTemplate(makeRequest("/api/settings/workflow-template"), makeContext());
    expect(res.status).toBe(401);
  });

  it("rejects agents without project:read", async () => {
    authState.current = agent(["task:read"]);
    const res = await getTemplate(makeRequest("/api/settings/workflow-template"), makeContext());
    expect(res.status).toBe(403);
  });

  it("returns template detail for users", async () => {
    const res = await getTemplate(makeRequest("/api/settings/workflow-template"), makeContext());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.template.revision).toBe(3);
  });

  it("returns template detail for agents with project:read", async () => {
    authState.current = agent(["project:read"]);
    const res = await getTemplate(makeRequest("/api/settings/workflow-template"), makeContext());
    expect(res.status).toBe(200);
  });
});

describe("PUT /api/settings/workflow-template", () => {
  const payload = { statuses: [], transitions: [] };

  it("requires authentication", async () => {
    authState.current = null;
    const res = await putTemplate(makeRequest("/api/settings/workflow-template", { method: "PUT", body: payload }), makeContext());
    expect(res.status).toBe(401);
  });

  it("rejects agents with only project:write (project editors cannot mutate the company template)", async () => {
    authState.current = agent(["project:read", "project:write"]);
    const res = await putTemplate(makeRequest("/api/settings/workflow-template", { method: "PUT", body: payload }), makeContext());
    expect(res.status).toBe(403);
    expect(svc.update).not.toHaveBeenCalled();
  });

  it("rejects agents with only task/document write permissions", async () => {
    authState.current = agent(["task:write", "document:write"]);
    const res = await putTemplate(makeRequest("/api/settings/workflow-template", { method: "PUT", body: payload }), makeContext());
    expect(res.status).toBe(403);
  });

  it("rejects agents even with project:admin because configuration is human-only in v1", async () => {
    authState.current = agent(["project:admin"]);
    const res = await putTemplate(makeRequest("/api/settings/workflow-template", { method: "PUT", body: payload }), makeContext());
    expect(res.status).toBe(403);
    expect(svc.update).not.toHaveBeenCalled();
  });

  it("rejects agents even with the document/workspace-settings write bit", async () => {
    authState.current = agent(["document:write"]);
    const res = await putTemplate(makeRequest("/api/settings/workflow-template", { method: "PUT", body: payload }), makeContext());
    expect(res.status).toBe(403);
    expect(svc.update).not.toHaveBeenCalled();
  });

  it("rejects workspace users without workspace-admin authority", async () => {
    authState.current = user(false);
    const res = await putTemplate(makeRequest("/api/settings/workflow-template", { method: "PUT", body: payload }), makeContext());
    expect(res.status).toBe(403);
    expect(svc.update).not.toHaveBeenCalled();
  });

  it("allows human workspace administrators", async () => {
    const res = await putTemplate(makeRequest("/api/settings/workflow-template", { method: "PUT", body: payload }), makeContext());
    expect(res.status).toBe(200);
    expect(svc.update).toHaveBeenCalledWith(
      companyUuid,
      payload,
      expect.objectContaining({ actorType: "user" }),
    );
  });

  it("maps in-use failures to 409 with structured details", async () => {
    svc.update.mockRejectedValue(new TemplateStatusInUseError(statusUuid, "in_progress", 7, 2));
    const res = await putTemplate(makeRequest("/api/settings/workflow-template", { method: "PUT", body: payload }), makeContext());
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.error.code).toBe("STATUS_IN_USE");
    expect(body.error.details.usageCount).toBe(7);
    expect(body.error.details.statusUuid).toBe(statusUuid);
  });

  it("maps validation failures to 400", async () => {
    svc.update.mockRejectedValue(new WorkflowValidationError("duplicate_transition", "dupe"));
    const res = await putTemplate(makeRequest("/api/settings/workflow-template", { method: "PUT", body: payload }), makeContext());
    expect(res.status).toBe(400);
  });
});

describe("POST /api/settings/workflow-template/statuses/[statusUuid]/archive", () => {
  it("rejects project-editor agents without workspace-template authority", async () => {
    authState.current = agent(["project:write"]);
    const res = await archiveStatus(makeRequest(`/api/settings/workflow-template/statuses/${statusUuid}/archive`, { method: "POST", body: {} }), makeStatusContext());
    expect(res.status).toBe(403);
    expect(svc.archive).not.toHaveBeenCalled();
  });

  it("archives without a migration target", async () => {
    const res = await archiveStatus(makeRequest(`/api/settings/workflow-template/statuses/${statusUuid}/archive`, { method: "POST", body: {} }), makeStatusContext());
    expect(res.status).toBe(200);
    expect(svc.archive).toHaveBeenCalledWith(
      companyUuid,
      statusUuid,
      { migrationTargetUuid: null },
      expect.objectContaining({ actorType: "user" }),
    );
  });

  it("passes a migration target through", async () => {
    const res = await archiveStatus(
      makeRequest(`/api/settings/workflow-template/statuses/${statusUuid}/archive`, {
        method: "POST",
        body: { migrationTargetUuid: "target-1" },
      }),
      makeStatusContext(),
    );
    expect(res.status).toBe(200);
    expect(svc.archive).toHaveBeenCalledWith(
      companyUuid,
      statusUuid,
      { migrationTargetUuid: "target-1" },
      expect.anything(),
    );
  });

  it("returns 400 for malformed JSON instead of treating it as no migration target", async () => {
    const res = await archiveStatus(
      makeMalformedJsonRequest(`/api/settings/workflow-template/statuses/${statusUuid}/archive`, "POST"),
      makeStatusContext(),
    );
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.error.code).toBe("BAD_REQUEST");
    expect(svc.archive).not.toHaveBeenCalled();
  });

  it("maps in-use to 409", async () => {
    svc.archive.mockRejectedValue(new TemplateStatusInUseError(statusUuid, "in_progress", 2, 1));
    const res = await archiveStatus(makeRequest(`/api/settings/workflow-template/statuses/${statusUuid}/archive`, { method: "POST", body: {} }), makeStatusContext());
    expect(res.status).toBe(409);
  });
});

describe("DELETE /api/settings/workflow-template/statuses/[statusUuid]", () => {
  it("rejects project-editor agents without workspace-template authority", async () => {
    authState.current = agent(["project:write", "task:write"]);
    const res = await deleteStatus(makeRequest(`/api/settings/workflow-template/statuses/${statusUuid}`, { method: "DELETE" }), makeStatusContext());
    expect(res.status).toBe(403);
    expect(svc.remove).not.toHaveBeenCalled();
  });

  it("deletes an unused status", async () => {
    const res = await deleteStatus(makeRequest(`/api/settings/workflow-template/statuses/${statusUuid}`, { method: "DELETE" }), makeStatusContext());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.deleted).toBe(true);
    expect(svc.remove).toHaveBeenCalledWith(
      companyUuid,
      statusUuid,
      { migrationTargetUuid: null },
      expect.anything(),
    );
  });

  it("passes the migration target query param", async () => {
    const res = await deleteStatus(
      makeRequest(`/api/settings/workflow-template/statuses/${statusUuid}?migrationTargetUuid=target-9`, { method: "DELETE" }),
      makeStatusContext(),
    );
    expect(res.status).toBe(200);
    expect(svc.remove).toHaveBeenCalledWith(
      companyUuid,
      statusUuid,
      { migrationTargetUuid: "target-9" },
      expect.anything(),
    );
  });

  it("returns 400 for malformed JSON instead of treating it as no migration target", async () => {
    const res = await deleteStatus(
      makeMalformedJsonRequest(`/api/settings/workflow-template/statuses/${statusUuid}`, "DELETE"),
      makeStatusContext(),
    );
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.error.code).toBe("BAD_REQUEST");
    expect(svc.remove).not.toHaveBeenCalled();
  });

  it("maps in-use to 409 with details", async () => {
    svc.remove.mockRejectedValue(new TemplateStatusInUseError(statusUuid, "in_progress", 3, 2));
    const res = await deleteStatus(makeRequest(`/api/settings/workflow-template/statuses/${statusUuid}`, { method: "DELETE" }), makeStatusContext());
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.error.details.projectCount).toBe(2);
  });
});
