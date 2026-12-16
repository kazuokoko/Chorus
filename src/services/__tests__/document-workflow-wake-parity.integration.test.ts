// Document-first wake parity across listener/event-router/notification-turn/prompts/turn labels.
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({
  default: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    child: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
  },
}));

import {
  NOTIFICATION_ACTION_TO_TURN_TRIGGER,
  triggerForAction,
} from "@/services/notification-turn";
import { TURN_TRIGGERS } from "@/services/daemon-session.service";
import { ACTION_TO_TURN_TRIGGER } from "../../../cli/event-router.mjs";
import { buildPrompt, WAKE_ACTIONS } from "../../../cli/prompts.mjs";

const AGENT_ACTIONS = [
  "document_workflow_survey_requested",
  "document_workflow_elaboration_answered",
  "document_workflow_survey_approved",
  "document_workflow_changes_requested",
  "document_workflow_proposal_rejected",
  "document_workflow_proposal_revoked",
  "document_workflow_proposal_closed",
  "document_workflow_implementation_started",
] as const;

const HUMAN_ONLY_ACTIONS = [
  "document_workflow_elaboration_requested",
  "document_workflow_survey_submitted",
  "document_workflow_proposal_submitted",
  "document_workflow_cancelled",
  "document_workflow_done",
] as const;

function sample(action: string) {
  return {
    uuid: "n-1",
    projectUuid: "project-1",
    entityType: "document_workflow_run",
    entityUuid: "run-1",
    entityTitle: "Design Spec",
    action,
    message: "workflow update",
    actorType: "user",
    actorUuid: "user-1",
    actorName: "Alice",
    sessionId: "document:doc-1",
  };
}

describe("document-first wake action parity", () => {
  it("registers the 8 agent-actionable actions in every hop with canonical trigger document_workflow", () => {
    expect(TURN_TRIGGERS).toContain("document_workflow");
    for (const action of AGENT_ACTIONS) {
      expect(NOTIFICATION_ACTION_TO_TURN_TRIGGER[action]).toBe("document_workflow");
      expect(triggerForAction(action)).toBe("document_workflow");
      expect(ACTION_TO_TURN_TRIGGER[action]).toBe("document_workflow");
      expect(WAKE_ACTIONS.has(action)).toBe(true);
      const prompt = buildPrompt(sample(action));
      expect(prompt, `${action} must render a prompt`).not.toBeNull();
    }
  });

  it("keeps human notification-only actions out of turn triggers and wake prompts", () => {
    for (const action of HUMAN_ONLY_ACTIONS) {
      expect(NOTIFICATION_ACTION_TO_TURN_TRIGGER).not.toHaveProperty(action);
      expect(triggerForAction(action)).toBeNull();
      expect(ACTION_TO_TURN_TRIGGER).not.toHaveProperty(action);
      expect(WAKE_ACTIONS.has(action)).toBe(false);
      expect(buildPrompt(sample(action))).toBeNull();
    }
  });

  it("does not create a DaemonSessionTurn for human-only document workflow actions", () => {
    // Trigger table is the notification-turn chokepoint gate; absence means no turn is created.
    for (const action of HUMAN_ONLY_ACTIONS) {
      expect(NOTIFICATION_ACTION_TO_TURN_TRIGGER[action]).toBeUndefined();
    }
  });
});

describe("document-first daemon prompts", () => {
  it("survey requested drives the complete survey and submit tool chain", () => {
    const prompt = buildPrompt(sample("document_workflow_survey_requested"))!;
    expect(prompt).toContain("chorus_get_document_workflow");
    expect(prompt).toContain("survey_input");
    expect(prompt).toContain("chorus_pm_update_document_workflow_survey");
    expect(prompt).toContain("chorus_pm_start_document_workflow_elaboration");
    expect(prompt).toContain("tech_design");
    expect(prompt).toContain("spec");
    expect(prompt).toContain("chorus_pm_submit_document_survey");
  });

  it("elaboration answered resumes survey instead of idea validation/proposal authoring", () => {
    const prompt = buildPrompt(sample("document_workflow_elaboration_answered"))!;
    expect(prompt).toContain("chorus_get_document_workflow_elaboration");
    expect(prompt.toLowerCase()).toContain("resume");
    expect(prompt.toLowerCase()).toContain("survey");
    expect(prompt).not.toContain("chorus_pm_validate_elaboration");
    expect(prompt).not.toContain("proceed to a proposal");
  });

  it("survey approved prompts proposal authoring without duplicating the input document", () => {
    const prompt = buildPrompt(sample("document_workflow_survey_approved"))!;
    expect(prompt).toContain("chorus_pm_create_proposal");
    expect(prompt).toContain("documentWorkflowRunUuid");
    expect(prompt).toContain("inputType");
    expect(prompt).toContain("documentDrafts");
    expect(prompt).toContain("chorus_pm_add_task_draft");
    expect(prompt).toContain("chorus_pm_add_document_draft");
    expect(prompt).toContain("chorus_pm_validate_proposal");
    expect(prompt).toContain("chorus_pm_submit_proposal");
  });

  it("changes requested prompts document normalization and resubmission", () => {
    const prompt = buildPrompt(sample("document_workflow_changes_requested"))!;
    expect(prompt).toContain("chorus_get_document_workflow");
    expect(prompt).toContain("chorus_pm_update_document");
    expect(prompt).toContain("chorus_pm_update_document_workflow_survey");
    expect(prompt).toContain("chorus_pm_submit_document_survey");
  });

  it.each([
    ["document_workflow_proposal_rejected", "REJECTED"],
    ["document_workflow_proposal_revoked", "REVOKED"],
  ])("%s revises the same draft proposal", (action, label) => {
    const prompt = buildPrompt(sample(action))!;
    expect(prompt).toContain(label);
    expect(prompt).toContain("chorus_get_proposal");
    expect(prompt).toContain("SAME draft proposal");
    expect(prompt).toContain("chorus_pm_validate_proposal");
    expect(prompt).toContain("chorus_pm_submit_proposal");
  });

  it("proposal closed prompts a replacement proposal linked to the same run", () => {
    const prompt = buildPrompt(sample("document_workflow_proposal_closed"))!;
    expect(prompt).toContain("CLOSED");
    expect(prompt).toContain("REPLACEMENT proposal");
    expect(prompt).toContain("documentWorkflowRunUuid");
    expect(prompt).toContain("chorus_pm_submit_proposal");
    expect(prompt).toContain("Do not reopen");
  });

  it("implementation started prompts task orchestration without assuming an Idea", () => {
    const prompt = buildPrompt(sample("document_workflow_implementation_started"))!;
    expect(prompt).toContain("chorus_get_document_workflow");
    expect(prompt).toContain("chorus_get_proposal");
    expect(prompt).toContain("chorus_list_tasks");
    expect(prompt).toContain("chorus_get_unblocked_tasks");
    expect(prompt).toContain("dependency order");
    expect(prompt).toContain("NO Idea");
  });

  it("adds a document-scoped (not review read-only) session header", () => {
    const prompt = buildPrompt(sample("document_workflow_survey_requested"))!;
    expect(prompt).toContain("document-scoped workflow session for document doc-1");
    expect(prompt).not.toContain("review-scoped session");
    expect(prompt).not.toContain("Stay read-only");
  });
});
