// Unit coverage for the document-first start policy (permissions, capabilities,
// assignee validation, offline/cwd target requirements) and orchestrator
// candidate eligibility. No DB is touched; prisma + access helpers are mocked.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@/types/auth";

const mocks = vi.hoisted(() => {
  class ProjectNotFoundError extends Error {
    constructor(entity: string = "project") {
      super(`${entity} not found`);
      this.name = "ProjectNotFoundError";
    }
  }
  const state = {
    authAccess: { project: { uuid: "project-1" } as { uuid: string } | null, level: "editor" as string },
    canAccess: true,
    project: { uuid: "project-1", documentFirstEnabled: true } as
      | { uuid: string; documentFirstEnabled?: boolean }
      | null,
    agent: {
      uuid: "agent-1",
      roles: ["developer"],
      permissions: [
        "document:read",
        "document:write",
        "proposal:read",
        "proposal:write",
        "task:read",
        "task:write",
        "project:read",
      ],
      ownerUuid: "owner-1",
    } as
      | {
          uuid: string;
          roles: string[];
          permissions: string[];
          ownerUuid: string | null;
        }
      | null,
    instance: { uuid: "inst-1", agentUuid: "agent-1", host: "host-inst", cwd: "/inst/cwd" } as
      | { uuid: string; agentUuid: string; host: string; cwd: string | null }
      | null,
    cwdTarget: {
      source: "project_fixed",
      host: "host-fixed",
      cwd: "/repo",
      availability: "ready",
    } as {
      source: string;
      host: string | null;
      cwd: string | null;
      availability: string;
    },
    agents: [] as Array<{
      uuid: string;
      name: string;
      roles: string[];
      permissions: string[];
    }>,
    candidateAccess: new Map<string, boolean>(),
  };
  return {
    state,
    ProjectNotFoundError,
    computeProjectAccess: vi.fn(async () => mocks.state.authAccess),
    canActorAccessProject: vi.fn(async (_company: string, actor: { type: string; uuid: string }) => {
      if (actor.type === "agent" && mocks.state.candidateAccess.size > 0) {
        return mocks.state.candidateAccess.get(actor.uuid) ?? true;
      }
      return mocks.state.canAccess;
    }),
    resolveProjectAgentCwdTarget: vi.fn(async () => mocks.state.cwdTarget),
  };
});

const tx = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  document: { findFirst: vi.fn() },
  documentWorkflowRun: { findFirst: vi.fn(), create: vi.fn() },
  documentVersion: { create: vi.fn() },
}));

const prismaMock = vi.hoisted(() => ({
  document: { findFirst: vi.fn() },
  project: { findFirst: vi.fn() },
  agent: { findFirst: vi.fn(), findMany: vi.fn() },
  agentInstance: { findFirst: vi.fn() },
  $transaction: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/event-bus", () => ({
  eventBus: { emit: vi.fn(), emitChange: vi.fn(), emitProjectAccessChanged: vi.fn() },
}));
vi.mock("@/services/activity.service", () => ({
  createActivity: vi.fn(),
  createActivityInTx: vi.fn(async () => ({ publish: () => {} })),
}));
vi.mock("@/services/project-access.service", () => ({
  ProjectNotFoundError: mocks.ProjectNotFoundError,
  levelAtLeast: (actual: string, min: string) => {
    const rank: Record<string, number> = { none: 0, viewer: 1, editor: 2, admin: 3 };
    return (rank[actual] ?? 0) >= (rank[min] ?? 0);
  },
  computeProjectAccess: mocks.computeProjectAccess,
  canActorAccessProject: mocks.canActorAccessProject,
}));
vi.mock("@/services/project-agent-cwd.service", () => ({
  resolveProjectAgentCwdTarget: mocks.resolveProjectAgentCwdTarget,
}));
vi.mock("@/services/daemon-connection.service", () => ({
  listConnectionsForAgent: vi.fn(async () => []),
}));

import {
  listWorkflowOrchestratorCandidates,
  startDocumentWorkflowRun,
} from "@/services/document-workflow.service";

const companyUuid = "company-1";
const projectUuid = "project-1";
const documentUuid = "doc-1";
const agentUuid = "agent-1";

const documentRow = {
  uuid: documentUuid,
  companyUuid,
  projectUuid,
  version: 1,
  title: "Design Doc",
  type: "prd",
  content: "# Doc",
};

const userAuth: AuthContext = { type: "user", companyUuid, actorUuid: "owner-1" };

function startParams(overrides: Record<string, unknown> = {}) {
  return {
    companyUuid,
    projectUuid,
    documentUuid,
    surveyScope: "document_only",
    assigneeType: "agent",
    assigneeUuid: agentUuid,
    createdByType: "user",
    createdByUuid: "owner-1",
    auth: userAuth,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.authAccess = { project: { uuid: projectUuid }, level: "editor" };
  mocks.state.canAccess = true;
  mocks.state.project = { uuid: projectUuid, documentFirstEnabled: true };
  mocks.state.agent = {
    uuid: agentUuid,
    roles: ["developer"],
    permissions: [
      "document:read",
      "document:write",
      "proposal:read",
      "proposal:write",
      "task:read",
      "task:write",
      "project:read",
    ],
    ownerUuid: "owner-1",
  };
  mocks.state.instance = { uuid: "inst-1", agentUuid, host: "host-inst", cwd: "/inst/cwd" };
  mocks.state.cwdTarget = {
    source: "project_fixed",
    host: "host-fixed",
    cwd: "/repo",
    availability: "ready",
  };
  mocks.state.agents = [];
  mocks.state.candidateAccess = new Map();

  prismaMock.document.findFirst.mockResolvedValue(documentRow);
  prismaMock.project.findFirst.mockImplementation(async () => mocks.state.project);
  prismaMock.agent.findFirst.mockImplementation(async (args: { where?: { uuid?: string } }) => {
    if (args?.where?.uuid === agentUuid || args?.where?.uuid === undefined) return mocks.state.agent;
    return null;
  });
  prismaMock.agent.findMany.mockImplementation(async () => mocks.state.agents);
  prismaMock.agentInstance.findFirst.mockImplementation(async () => mocks.state.instance);
  prismaMock.$transaction.mockImplementation(async (fn: (t: unknown) => unknown) => fn(tx));

  tx.$queryRaw.mockResolvedValue([{ uuid: documentUuid }]);
  tx.document.findFirst.mockResolvedValue(documentRow);
  tx.documentWorkflowRun.findFirst.mockResolvedValue(null);
  tx.documentVersion.create.mockResolvedValue({
    uuid: "ver-1",
    version: 1,
    contentHash: "hash-1",
  });
  tx.documentWorkflowRun.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    uuid: "run-1",
    ...data,
    createdAt: new Date("2026-12-16T00:00:00Z"),
    updatedAt: new Date("2026-12-16T00:00:00Z"),
  }));
});

describe("document workflow start policy", () => {
  it("rejects human assignees (assigneeType=user) on the low-level primitive", async () => {
    await expect(
      startDocumentWorkflowRun(startParams({ assigneeType: "user", assigneeUuid: "user-1" })),
    ).rejects.toThrow(/assigneeType=user is not supported/i);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("rejects invalid survey scopes before touching the database", async () => {
    await expect(startDocumentWorkflowRun(startParams({ surveyScope: "everything" }))).rejects.toThrow(
      /Invalid surveyScope/i,
    );
    expect(prismaMock.document.findFirst).not.toHaveBeenCalled();
  });

  it("starts even when the legacy documentFirstEnabled column is false (gate removed)", async () => {
    mocks.state.project = { uuid: projectUuid, documentFirstEnabled: false };
    const run = await startDocumentWorkflowRun(startParams());
    expect(run.uuid).toBe("run-1");
    expect(prismaMock.project.findFirst).toHaveBeenCalledWith({
      where: { uuid: projectUuid, companyUuid },
      select: { uuid: true },
    });
  });

  it("validates inputDocumentUuids additively: persists deduped bundle and rejects an active attached document without creating a partial run", async () => {
    const secondDoc = {
      uuid: "doc-2",
      companyUuid,
      projectUuid,
      version: 1,
      title: "Attached Spec",
      type: "spec",
      content: "# Attached",
    };
    tx.document.findFirst.mockImplementation(async (args: { where?: { uuid?: string } }) =>
      args?.where?.uuid === "doc-2" ? secondDoc : documentRow,
    );
    tx.documentWorkflowRun.findFirst.mockImplementation(async (args: {
      where?: { documentUuid?: string; OR?: Array<{ documentUuid?: string }> };
    }) => {
      const requested =
        args?.where?.documentUuid ?? args?.where?.OR?.[0]?.documentUuid;
      return requested === "doc-2" ? { uuid: "active-run" } : null;
    });

    await expect(
      startDocumentWorkflowRun(
        startParams({ inputDocumentUuids: ["doc-2", documentUuid, "doc-2"] }),
      ),
    ).rejects.toThrow(/active document workflow run already exists for document "Attached Spec" \(doc-2\)/i);
    expect(tx.documentWorkflowRun.create).not.toHaveBeenCalled();

    tx.documentWorkflowRun.findFirst.mockResolvedValue(null);
    const run = await startDocumentWorkflowRun(
      startParams({ inputDocumentUuids: ["doc-2", documentUuid, "doc-2"] }),
    );
    expect(run.inputDocumentUuids).toEqual(["doc-2"]);
    expect(tx.documentWorkflowRun.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ inputDocumentUuids: ["doc-2"] }),
      }),
    );

    // Missing attached doc rejects clearly and creates no run.
    tx.documentWorkflowRun.create.mockClear();
    tx.document.findFirst.mockImplementation(async (args: { where?: { uuid?: string } }) =>
      args?.where?.uuid === "missing-doc" ? null : documentRow,
    );
    await expect(
      startDocumentWorkflowRun(startParams({ inputDocumentUuids: ["missing-doc"] })),
    ).rejects.toThrow(/Input document not found: missing-doc/i);
    expect(tx.documentWorkflowRun.create).not.toHaveBeenCalled();
  });

  it("rejects when the project does not exist in the caller company", async () => {
    mocks.state.project = null;
    await expect(startDocumentWorkflowRun(startParams())).rejects.toThrow(/Project not found/i);
  });

  it("requires the orchestrator assignee to hold every required capability", async () => {
    mocks.state.agent = {
      ...mocks.state.agent!,
      permissions: ["document:read", "document:write"],
    };
    await expect(startDocumentWorkflowRun(startParams())).rejects.toThrow(
      /missing required orchestrator permissions: .*proposal:write/i,
    );
  });

  it("requires the orchestrator agent to have project editor access", async () => {
    mocks.state.canAccess = false;
    await expect(startDocumentWorkflowRun(startParams())).rejects.toThrow(
      /Assignee agent does not have access to this project/i,
    );
  });

  it("rejects a caller from another company or without editor project access", async () => {
    await expect(
      startDocumentWorkflowRun(startParams({ auth: { ...userAuth, companyUuid: "other-company" } })),
    ).rejects.toThrow(/Access denied/i);

    mocks.state.authAccess = { project: null, level: "none" };
    await expect(startDocumentWorkflowRun(startParams())).rejects.toThrow(/project not found/i);

    mocks.state.authAccess = { project: { uuid: projectUuid }, level: "viewer" };
    await expect(startDocumentWorkflowRun(startParams())).rejects.toThrow(/Insufficient project access/i);
  });

  it("rejects document_and_code unless a ready hard cwd target (host + cwd) resolves", async () => {
    mocks.state.cwdTarget = {
      source: "unconfigured",
      host: null,
      cwd: null,
      availability: "online",
    };
    await expect(
      startDocumentWorkflowRun(startParams({ surveyScope: "document_and_code" })),
    ).rejects.toThrow(/requires an online execution target/i);

    mocks.state.cwdTarget = {
      source: "project_fixed",
      host: "host-fixed",
      cwd: "/repo",
      availability: "offline",
    };
    await expect(
      startDocumentWorkflowRun(startParams({ surveyScope: "document_and_code" })),
    ).rejects.toThrow(/requires an online execution target/i);

    // document_only never requires a cwd target, even when offline/unconfigured.
    mocks.resolveProjectAgentCwdTarget.mockClear();
    const run = await startDocumentWorkflowRun(startParams({ surveyScope: "document_only" }));
    expect(run.uuid).toBe("run-1");
    expect(mocks.resolveProjectAgentCwdTarget).not.toHaveBeenCalled();
  });

  it("supports a ready project-fixed or registered-instance hard cwd target", async () => {
    mocks.state.cwdTarget = {
      source: "project_fixed",
      host: "host-fixed",
      cwd: "/repo",
      availability: "ready",
    };
    const fixed = await startDocumentWorkflowRun(startParams({ surveyScope: "document_and_code" }));
    expect(fixed.cwdSource).toBe("project_fixed");
    expect(fixed.cwdHost).toBe("host-fixed");
    expect(fixed.runtimeCwd).toBe("/repo");

    mocks.state.cwdTarget = {
      source: "registered_instance",
      host: "host-inst",
      cwd: "/inst/cwd",
      availability: "ready",
    };
    const inst = await startDocumentWorkflowRun(
      startParams({
        surveyScope: "document_and_code",
        assigneeType: "agent_instance",
        assigneeUuid: "inst-1",
      }),
    );
    expect(inst).toMatchObject({
      assigneeType: "agent_instance",
      assigneeUuid: "inst-1",
      cwdSource: "registered_instance",
      cwdHost: "host-inst",
      runtimeCwd: "/inst/cwd",
    });
  });

  it("validates agent_instance assignment belongs to the company and resolves its owning agent", async () => {
    mocks.state.instance = null;
    await expect(
      startDocumentWorkflowRun(
        startParams({ assigneeType: "agent_instance", assigneeUuid: "missing-instance" }),
      ),
    ).rejects.toThrow(/Agent instance not found/i);
  });

  it("lists orchestrator candidates with missing capabilities and project-access eligibility", async () => {
    mocks.state.agents = [
      {
        uuid: "agent-ok",
        name: "Eligible",
        roles: ["admin"],
        permissions: [
          "document:read",
          "document:write",
          "proposal:read",
          "proposal:write",
          "task:read",
          "task:write",
          "project:read",
        ],
      },
      {
        uuid: "agent-no-perm",
        name: "ReadOnly",
        roles: [],
        permissions: ["document:read"],
      },
      {
        uuid: "agent-no-access",
        name: "Outsider",
        roles: ["admin"],
        permissions: [
          "document:read",
          "document:write",
          "proposal:read",
          "proposal:write",
          "task:read",
          "task:write",
          "project:read",
        ],
      },
    ];
    mocks.state.candidateAccess = new Map([
      ["agent-ok", true],
      ["agent-no-perm", true],
      ["agent-no-access", false],
    ]);

    const candidates = await listWorkflowOrchestratorCandidates({
      companyUuid,
      projectUuid,
      ownerUuid: "owner-1",
    });

    expect(candidates.find((c) => c.uuid === "agent-ok")).toMatchObject({
      eligible: true,
      missingPermissions: [],
      hasProjectAccess: true,
    });
    const readOnly = candidates.find((c) => c.uuid === "agent-no-perm")!;
    expect(readOnly.eligible).toBe(false);
    expect(readOnly.missingPermissions).toEqual(
      expect.arrayContaining(["document:write", "proposal:read", "task:write"]),
    );
    expect(candidates.find((c) => c.uuid === "agent-no-access")).toMatchObject({
      eligible: false,
      missingPermissions: [],
      hasProjectAccess: false,
    });
  });
});
