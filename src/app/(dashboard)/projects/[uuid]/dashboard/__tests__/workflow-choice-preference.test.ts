// @vitest-environment jsdom
//
// Unit tests for the remember-last workflow-choice preference used by the
// unified "Start A Feature" dialog. The key is scoped per company + user and
// shared across every project; invalid or missing values fall back to null so
// callers default to Idea-first.

import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  DEFAULT_WORKFLOW_CHOICE,
  readWorkflowChoice,
  storeWorkflowChoice,
  workflowChoiceStorageKey,
  type WorkflowChoice,
} from "../workflow-choice-preference";

const COMPANY_A = "company-aaaa";
const COMPANY_B = "company-bbbb";
const USER_A = "user-aaaa";
const USER_B = "user-bbbb";
const keyA = `chorus:lastWorkflowChoice:${COMPANY_A}:${USER_A}`;

describe("workflowChoiceStorageKey", () => {
  it("uses the approved company+user key format", () => {
    expect(workflowChoiceStorageKey(COMPANY_A, USER_A)).toBe(keyA);
  });
});

describe("readWorkflowChoice / storeWorkflowChoice", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("defaults to idea_first", () => {
    expect(DEFAULT_WORKFLOW_CHOICE).toBe("idea_first");
  });

  it("returns null when no preference is stored", () => {
    expect(readWorkflowChoice(COMPANY_A, USER_A)).toBeNull();
  });

  it("round-trips both valid workflow choices", () => {
    (["idea_first", "document_first"] as WorkflowChoice[]).forEach((choice) => {
      storeWorkflowChoice(choice, COMPANY_A, USER_A);
      expect(readWorkflowChoice(COMPANY_A, USER_A)).toBe(choice);
    });
  });

  it("stores the exact approved key", () => {
    storeWorkflowChoice("document_first", COMPANY_A, USER_A);
    expect(window.localStorage.getItem(keyA)).toBe("document_first");
  });

  it("ignores an invalid stored value", () => {
    window.localStorage.setItem(keyA, "something_else");
    expect(readWorkflowChoice(COMPANY_A, USER_A)).toBeNull();
  });

  it("scopes preferences per user and per company", () => {
    storeWorkflowChoice("document_first", COMPANY_A, USER_A);
    expect(readWorkflowChoice(COMPANY_A, USER_B)).toBeNull();
    expect(readWorkflowChoice(COMPANY_B, USER_A)).toBeNull();
  });

  it("is a safe no-op when identity is missing", () => {
    storeWorkflowChoice("document_first", null, USER_A);
    storeWorkflowChoice("document_first", COMPANY_A, undefined);
    expect(window.localStorage.length).toBe(0);
    expect(readWorkflowChoice(null, USER_A)).toBeNull();
    expect(readWorkflowChoice(COMPANY_A, undefined)).toBeNull();
  });

  it("degrades gracefully when localStorage throws", () => {
    const getSpy = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("storage disabled");
      });
    const setSpy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("storage disabled");
      });
    try {
      expect(() =>
        storeWorkflowChoice("document_first", COMPANY_A, USER_A),
      ).not.toThrow();
      expect(readWorkflowChoice(COMPANY_A, USER_A)).toBeNull();
    } finally {
      getSpy.mockRestore();
      setSpy.mockRestore();
    }
  });
});
