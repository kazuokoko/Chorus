import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

const surfaces = [
  {
    name: "standalone",
    overview: "public/skill/chorus/SKILL.md",
    develop: "public/skill/develop-chorus/SKILL.md",
  },
  {
    name: "claude",
    overview: "public/chorus-plugin/skills/chorus/SKILL.md",
    develop: "public/chorus-plugin/skills/develop/SKILL.md",
  },
  {
    name: "codex",
    overview: "plugins/chorus/skills/chorus/SKILL.md",
    develop: "plugins/chorus/skills/develop/SKILL.md",
  },
  {
    name: "openclaw",
    overview: "packages/openclaw-plugin/skills/chorus/SKILL.md",
    develop: "packages/openclaw-plugin/skills/develop/SKILL.md",
  },
  {
    name: "kiro",
    overview: "public/kiro-plugin/.kiro/steering/chorus.md",
    develop: "public/kiro-plugin/.kiro/skills/chorus-develop/SKILL.md",
  },
  {
    name: "pi",
    overview: "packages/chorus-pi/skills/chorus/SKILL.md",
    develop: "packages/chorus-pi/skills/develop/SKILL.md",
  },
  {
    name: "dsh",
    overview: "packages/chorus-dsh/skills/chorus/SKILL.md",
    develop: "packages/chorus-dsh/skills/develop-chorus/SKILL.md",
  },
  {
    name: "hermes",
    overview: "packages/chorus-hermes/chorus/skills/chorus/SKILL.md",
    develop: "packages/chorus-hermes/chorus/skills/develop/SKILL.md",
  },
] as const;

const READ_TOOL = "chorus_get_task_workflow";
const TRANSITION_TOOL = "chorus_workflow_transition_task";

describe("workflow MCP tool documentation parity", () => {
  it("documents both exact tool names in the internal MCP reference", () => {
    const docs = read("docs/MCP_TOOLS.md");
    expect(docs).toContain(`### ${READ_TOOL}`);
    expect(docs).toContain(`### ${TRANSITION_TOOL}`);
    expect(docs).toContain("expectedWorkflowStatusUuid");
    expect(docs).toContain("workflow_final_completion_auto");
  });

  for (const surface of surfaces) {
    it(`${surface.name} overview and develop skill document both exact tool names`, () => {
      for (const file of [surface.overview, surface.develop]) {
        const text = read(file);
        expect(text).toContain(READ_TOOL);
        expect(text).toContain(TRANSITION_TOOL);
        expect(text).toContain("expectedWorkflowStatusUuid");
      }
    });

    it(`${surface.name} overview and develop skill document workflow wake/transition semantics`, () => {
      for (const file of [surface.overview, surface.develop]) {
        const normalized = read(file).toLowerCase().replace(/\s+/g, " ");

        expect(normalized).toMatch(/trigger-only/);
        expect(normalized).toContain("task assignee never changes");

        expect(normalized).toContain("stale_source");
        expect(normalized).toMatch(/targetstatusuuid|transitionuuid/);
        expect(normalized).toMatch(/explicittargetrequired/);

        expect(normalized).toContain("backup");
        expect(normalized).toContain("notify-only");
        expect(normalized).toMatch(/never arbitrarily rerouted/);
        expect(normalized).toMatch(/visibly stalled/);

        expect(normalized).toMatch(/automation is paused/);
        expect(normalized).toMatch(/no further automated wakes/);
        expect(normalized).toContain("resume");
        expect(normalized).toMatch(/manual (human )?transition/);

        expect(normalized).toContain("manual_gates");
        expect(normalized).toContain("agent_handoff");
        expect(normalized).toContain("full_auto");
        expect(normalized).toContain("dev-passed");
        expect(normalized).toContain("non-empty evidence");
        expect(normalized).toContain("task:admin");
        expect(normalized).toContain("manual_only");
      }
    });

    it(`${surface.name} develop skill documents the operational sequence`, () => {
      const normalized = read(surface.develop).toLowerCase().replace(/\s+/g, " ");
      expect(normalized).toContain("chorus_report_work");
      expect(normalized).toContain("chorus_report_criteria_self_check");
      expect(normalized).toMatch(/comment and stop/);
      expect(normalized).toMatch(/never force the move through `chorus_update_task`/);
    });
  }
});
