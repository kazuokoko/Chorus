// @vitest-environment jsdom

import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../../messages/en.json";
import zh from "../../../../../../../../messages/zh.json";
import ja from "../../../../../../../../messages/ja.json";
import ko from "../../../../../../../../messages/ko.json";
import viMessages from "../../../../../../../../messages/vi.json";
import { ProposalValidationChecklist } from "../proposal-validation-checklist";

const ALL_LOCALES = { en, zh, ja, ko, vi: viMessages };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.each(Object.entries({ en, zh }))("%s validation checklist", (locale, messages) => {
  it("renders the localized cycle path even when the issue has no field", async () => {
    const cycle = "Parser -> Tests -> Parser";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: { valid: false, issues: [{
        id: "E-DEP-CYCLE",
        level: "error",
        message: `Task drafts form a dependency cycle: ${cycle}`,
        params: { cycle },
      }] } }),
    }));
    const onError = vi.fn();
    render(
      <NextIntlClientProvider locale={locale} messages={messages} onError={onError}>
        <ProposalValidationChecklist projectUuid="project" proposalUuid="proposal" status="draft" />
      </NextIntlClientProvider>,
    );

    await screen.findByText(locale === "en" ? "1 error" : "1 个错误");
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByText(messages.proposalValidation["E-DEP-CYCLE"].replace("{cycle}", cycle))).toBeTruthy();
    expect(onError).not.toHaveBeenCalled();
  });
});

describe.each(Object.entries(ALL_LOCALES))("%s document-first validation checklist", (locale, messages) => {
  it("renders localized E-DOC-* messages for repeated INPUT/RUN variants with no missing-message errors", async () => {
    const issues = [
      { id: "E-DOC-INPUT", level: "error", message: "Input document missing", field: "doc-missing", params: { variant: "missing" } },
      { id: "E-DOC-INPUT", level: "error", message: "Run input missing", field: "doc-run", params: { variant: "run" } },
      { id: "E-DOC-PROJECT", level: "error", message: "Wrong project", field: "Doc A" },
      { id: "E-DOC-RUN", level: "error", message: "Run not found", params: { variant: "not_found" } },
      { id: "E-DOC-RUN", level: "error", message: "Run wrong project", params: { variant: "project" } },
      { id: "E-DOC-SURVEY", level: "error", message: "Survey not approved" },
      { id: "E-DOC-TYPE", level: "error", message: "Bad snapshot type" },
      { id: "E-DOC-ACTIVE", level: "error", message: "Another active proposal" },
    ];
    const validationMessages = messages.proposalValidation as Record<string, string>;
    for (const id of ["E-DOC-INPUT", "E-DOC-PROJECT", "E-DOC-RUN", "E-DOC-SURVEY", "E-DOC-TYPE", "E-DOC-ACTIVE"]) {
      expect(validationMessages[id], `${locale} missing ${id}`).toBeTruthy();
    }

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: { valid: false, issues } }),
    }));
    const onError = vi.fn();
    const { container } = render(
      <NextIntlClientProvider locale={locale} messages={messages} onError={onError}>
        <ProposalValidationChecklist projectUuid="project" proposalUuid="proposal" status="draft" />
      </NextIntlClientProvider>,
    );

    fireEvent.click(await screen.findByRole("button"));
    const rows = Array.from(container.querySelectorAll(".space-y-2 > div > span.flex-1"));
    expect(rows).toHaveLength(issues.length);
    const texts = rows.map((node) => node.textContent ?? "");
    for (const text of texts) {
      expect(text.trim().length).toBeGreaterThan(0);
      expect(text).not.toMatch(/proposalValidation\.|E-DOC-/);
    }
    expect(texts[0]).toContain("doc-missing");
    expect(texts[1]).toContain("doc-run");
    expect(texts[0]).not.toBe(texts[1]);
    expect(texts[3]).not.toBe(texts[4]);
    expect(screen.queryByText(/proposalValidation\.E-DOC/)).toBeNull();
    expect(onError).not.toHaveBeenCalled();
  });
});
