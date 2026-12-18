// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../../messages/en.json";

vi.mock("@/hooks/use-progress-router", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

const actions = vi.hoisted(() => ({
  approveProposalAction: vi.fn(),
  rejectProposalAction: vi.fn(),
  closeProposalAction: vi.fn(),
  revokeProposalAction: vi.fn(),
  submitProposalAction: vi.fn(),
  deleteProposalAction: vi.fn(),
}));
vi.mock("../actions", () => actions);

import { ProposalActions } from "../proposal-actions";

function renderActions(status: string) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ProposalActions proposalUuid="proposal-1" projectUuid="project-1" status={status} />
    </NextIntlClientProvider>,
  );
}

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: en.common.actions }));
}

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
});

describe("ProposalActions delete visibility", () => {
  it("offers delete for draft proposals alongside submit", async () => {
    const user = userEvent.setup();
    renderActions("draft");
    await openMenu(user);

    expect(screen.getByRole("menuitem", { name: en.proposals.submitForReview })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: en.proposals.deleteProposal })).toBeTruthy();
  });

  it("offers close for draft proposals alongside submit and delete", async () => {
    const user = userEvent.setup();
    renderActions("draft");
    await openMenu(user);

    expect(screen.getByRole("menuitem", { name: en.proposals.submitForReview })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: en.proposals.closeProposal })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: en.proposals.deleteProposal })).toBeTruthy();
  });

  it("hides delete for pending proposals and keeps the audited lifecycle actions", async () => {
    const user = userEvent.setup();
    renderActions("pending");
    await openMenu(user);

    expect(screen.getByRole("menuitem", { name: en.common.approve })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: en.common.reject })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: en.proposals.closeProposal })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: en.proposals.deleteProposal })).toBeNull();
  });

  it("hides delete for approved proposals and offers revoke instead", async () => {
    const user = userEvent.setup();
    renderActions("approved");
    await openMenu(user);

    expect(screen.getByRole("menuitem", { name: en.proposals.revokeProposal })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: en.proposals.deleteProposal })).toBeNull();
  });

  it("offers delete for closed proposals", async () => {
    const user = userEvent.setup();
    renderActions("closed");
    await openMenu(user);

    expect(screen.getByRole("menuitem", { name: en.proposals.deleteProposal })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: en.proposals.submitForReview })).toBeNull();
  });
});
