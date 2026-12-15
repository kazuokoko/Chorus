// @vitest-environment jsdom

import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import en from "../../../../messages/en.json";
import ja from "../../../../messages/ja.json";
import ko from "../../../../messages/ko.json";
import viMessages from "../../../../messages/vi.json";
import zh from "../../../../messages/zh.json";
import { useClientTypeLabel } from "@/components/agent-presence/hooks";

vi.mock("next-intl", async () => {
  const messages = (await import("../../../../messages/en.json")).default as unknown as Record<
    string,
    Record<string, string>
  >;
  return {
    useTranslations: (namespace: string) => (key: string) =>
      messages[namespace]?.[key] ?? `${namespace}.${key}`,
  };
});

describe("useClientTypeLabel", () => {
  it("renders the dsh product label through the shared presence resolver", () => {
    const { result } = renderHook(() => useClientTypeLabel());

    expect(result.current("dsh")).toBe("DeepSeek Harness");
  });

  it("renders the Hermes label for the hermes client type", () => {
    const { result } = renderHook(() => useClientTypeLabel());

    expect(result.current("hermes")).toBe("Hermes");
  });

  it("defines clientHermes in every supported locale", () => {
    for (const messages of [en, zh, ja, ko]) {
      expect(messages.agentConnections.clientHermes).toBe("Hermes");
    }
  });

  it("renders the TRAE CLI label for the trae client type", () => {
    const { result } = renderHook(() => useClientTypeLabel());

    expect(result.current("trae")).toBe("TRAE CLI");
  });

  it("defines clientTrae in every supported locale", () => {
    for (const messages of [en, zh, ja, ko]) {
      expect(messages.agentConnections.clientTrae).toBe("TRAE CLI");
    }
  });

  it("defines clientDsh in every supported locale", () => {
    for (const messages of [en, zh, ja, ko]) {
      expect(messages.agentConnections.clientDsh).toBe("DeepSeek Harness");
    }
  });

  it("renders labels for the ACP-stdio client types and defines them in every locale", () => {
    const { result } = renderHook(() => useClientTypeLabel());
    const expected = { opencode: "OpenCode", devin: "Devin", agy: "Antigravity", myagent: "MyAgent" };
    for (const [type, label] of Object.entries(expected)) expect(result.current(type)).toBe(label);
    for (const messages of [en, zh, ja, ko, viMessages]) {
      expect(messages.agentConnections.clientOpencode).toBe("OpenCode");
      expect(messages.agentConnections.clientDevin).toBe("Devin");
      expect(messages.agentConnections.clientAgy).toBe("Antigravity");
      expect(messages.agentConnections.clientMyagent).toBe("MyAgent");
    }
  });
});
