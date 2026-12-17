// Reconnect/backfill expectations for document-first workflow wakes:
// document_only starts queue an agent notification that unread-notification
// backfill can re-dispatch into the document session; human-only actions never wake.
import { describe, expect, it, vi } from "vitest";
import { createBackfill } from "../backfill.mjs";
import { EventRouter } from "../event-router.mjs";
import { WAKE_ACTIONS } from "../prompts.mjs";

const silent = { info() {}, warn() {}, error() {} };

function docNotification(overrides = {}) {
  return {
    uuid: "n-doc-1",
    projectUuid: "project-1",
    entityType: "document_workflow_run",
    entityUuid: "run-1",
    entityTitle: "Design Spec",
    action: "document_workflow_survey_requested",
    message: "Document workflow survey requested",
    actorType: "user",
    actorUuid: "user-1",
    actorName: "Alice",
    sessionId: "document:doc-1",
    ...overrides,
  };
}

function wire(notifications) {
  const seen = new Set();
  const enqueued = [];
  const mcpClient = {
    callTool: vi.fn(async (name, args) => {
      if (name !== "chorus_get_notifications") return {};
      if (args?.status === "unread") return { notifications };
      return { notifications };
    }),
  };
  const waker = {
    keyFor: vi.fn(async (notification) => ({
      key: `session:${notification.sessionId}`,
      rootIdeaUuid: null,
      directIdeaUuid: null,
    })),
    markQueued: vi.fn(),
    wake: vi.fn(async () => {}),
  };
  const queue = { enqueue: (key, task) => enqueued.push({ key, task }) };
  const router = new EventRouter({ mcpClient, waker, queue, wakeActions: WAKE_ACTIONS, seen, logger: silent });
  const backfill = createBackfill({
    mcpClient,
    dispatch: (event) => router.dispatch(event),
    seen,
    logger: silent,
  });
  return { enqueued, mcpClient, waker, router, backfill, seen };
}

describe("document-first reconnect backfill", () => {
  it("re-dispatches an unread document_workflow notification into the document session", async () => {
    const { enqueued, waker, backfill } = wire([docNotification()]);
    await backfill();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(enqueued).toHaveLength(1);
    expect(enqueued[0].key).toBe("session:document:doc-1");
    expect(waker.keyFor).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "document_workflow_survey_requested",
        entityType: "document_workflow_run",
        entityUuid: "run-1",
        sessionId: "document:doc-1",
      }),
    );
    expect(enqueued[0].task.notification).toMatchObject({
      action: "document_workflow_survey_requested",
      sessionId: "document:doc-1",
    });
  });

  it("dedupes a live notification followed by reconnect backfill", async () => {
    const { enqueued, router, backfill } = wire([docNotification()]);
    router.dispatch({ type: "new_notification", notificationUuid: "n-doc-1" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await backfill();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(enqueued).toHaveLength(1);
  });

  it.each([
    "document_workflow_elaboration_requested",
    "document_workflow_survey_submitted",
    "document_workflow_proposal_submitted",
    "document_workflow_cancelled",
    "document_workflow_done",
  ])("ignores human-only %s on backfill (notification-only, no wake)", async (action) => {
    const { enqueued, waker, backfill } = wire([docNotification({ action, uuid: `n-${action}` })]);
    await backfill();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(enqueued).toHaveLength(0);
    expect(waker.keyFor).not.toHaveBeenCalled();
  });
});
