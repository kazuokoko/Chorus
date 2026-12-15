import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACP_FAMILY, AcpSpawner, acpFamilyProfile, resolveAcpPath } from "../acp-spawner.mjs";
import { KNOWN_AGENTS, backendClientType, backendCli } from "../daemon-agent.mjs";
import { selectSpawner } from "../spawner-select.mjs";

const TYPES = ["opencode", "devin", "agy", "myagent"];

describe("ACP-stdio backend family", () => {
  it("defines a profile per ACP agent type that speaks `<bin> acp`", () => {
    expect(Object.keys(ACP_FAMILY).sort()).toEqual([...TYPES].sort());
    for (const t of TYPES) {
      expect(acpFamilyProfile(t).args).toEqual(["acp"]);
      expect(acpFamilyProfile(t).agentType).toBe(t);
    }
    expect(acpFamilyProfile("claude-code")).toBeNull();
    expect(acpFamilyProfile("toString")).toBeNull();
  });

  it("is recognised by the daemon (known agent, client type, CLI descriptor)", () => {
    for (const t of TYPES) {
      expect(KNOWN_AGENTS).toContain(t);
      expect(backendClientType(t)).toBe(t);
      expect(backendCli(t).envVar).toBe(`CHORUS_${t.toUpperCase()}_PATH`);
    }
  });

  it("selectSpawner returns an AcpSpawner for ACP types and never the claude default", () => {
    for (const t of TYPES) expect(selectSpawner(t, {})).toBeInstanceOf(AcpSpawner);
    expect(selectSpawner("claude-code", {})).not.toBeInstanceOf(AcpSpawner);
  });

  it("resolves the binary from the env override, then PATH", () => {
    const dir = mkdtempSync(join(tmpdir(), "acp-bin-"));
    const bin = join(dir, "devin");
    writeFileSync(bin, "#!/bin/sh\n");
    chmodSync(bin, 0o755);
    const profile = acpFamilyProfile("devin");
    expect(resolveAcpPath(profile, { env: { PATH: dir }, platform: "linux" })).toBe(bin);
    expect(resolveAcpPath(profile, { env: { CHORUS_DEVIN_PATH: bin, PATH: "" }, platform: "linux" })).toBe(bin);
    expect(resolveAcpPath(profile, { env: { PATH: "" }, platform: "linux" })).toBeNull();
  });
});
