// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PixelCanvas } from "@/components/pixel-canvas";

// Renders the REAL PixelCanvas (no component mocks) against a fake 2D context
// and a fake Image loader, then asserts the top bar's fillText calls carry the
// locale-driven agentCountLabel prop. This closes the gap where view tests
// mocked both the hook AND the canvas, so a regression that hardcodes count
// text (e.g. "N agent(s)") or caps the count would still pass all other tests.

function makeFakeCtx() {
  return {
    fillText: vi.fn(),
    fillRect: vi.fn(),
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    translate: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    strokeRect: vi.fn(),
    drawImage: vi.fn(),
    measureText: vi.fn(() => ({ width: 10 })),
  };
}

// Fake HTMLImageElement: loadImages() resolves once every image fires
// onload/onerror; jsdom never loads real images, so simulate success.
class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  complete = true;
  naturalWidth = 256;
  naturalHeight = 256;
  set src(_value: string) {
    queueMicrotask(() => this.onload?.());
  }
}

let rafCallback: ((now: number) => void) | null = null;

beforeEach(() => {
  rafCallback = null;
  vi.stubGlobal("Image", FakeImage);
  vi.stubGlobal("requestAnimationFrame", (cb: (now: number) => void) => {
    rafCallback = cb;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    rafCallback = null;
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("PixelCanvas top bar", () => {
  it("draws the locale-driven agentCountLabel via fillText (never hardcoded count text)", async () => {
    const ctx = makeFakeCtx();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      ctx as unknown as CanvasRenderingContext2D
    );

    render(
      <PixelCanvas
        slots={[]}
        projectName="Project X"
        agentCount={10}
        agentCountLabel="10 agents"
        collapsed={false}
        effects={[]}
        onEffectsConsumed={() => {}}
      />
    );

    // Flush the sprite-load microtasks so init render runs.
    await act(async () => {
      await Promise.resolve();
    });

    // The label prop reaches fillText verbatim (top bar, right-aligned slot).
    expect(ctx.fillText).toHaveBeenCalledWith("10 agents", 250, 8);
    // Project name is drawn too.
    expect(ctx.fillText).toHaveBeenCalledWith("Project X", 6, 8);
    // No hardcoded count copy like "agent(s)" anywhere in the drawn text.
    const drawn = ctx.fillText.mock.calls.map((call) => String(call[0]));
    expect(drawn.some((text) => text.includes("agent(s)"))).toBe(false);
    // The numeric count alone is never drawn either — the label is.
    expect(drawn).not.toContain("10");
  });

  it("redraws with the updated label when the agentCountLabel prop changes", async () => {
    const ctx = makeFakeCtx();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      ctx as unknown as CanvasRenderingContext2D
    );

    const { rerender } = render(
      <PixelCanvas
        slots={[]}
        projectName="Project X"
        agentCount={3}
        agentCountLabel="3 agents"
        collapsed={false}
        effects={[]}
        onEffectsConsumed={() => {}}
      />
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(ctx.fillText).toHaveBeenCalledWith("3 agents", 250, 8);

    // Prop change syncs into the ref; the next game-loop frame redraws it.
    rerender(
      <PixelCanvas
        slots={[]}
        projectName="Project X"
        agentCount={12}
        agentCountLabel="12 agents"
        collapsed={false}
        effects={[]}
        onEffectsConsumed={() => {}}
      />
    );
    await act(async () => {
      const frame = rafCallback;
      // Large timestamp guarantees the 10ms tick accumulator fires a render.
      frame?.(100_000);
    });
    expect(ctx.fillText).toHaveBeenCalledWith("12 agents", 250, 8);
  });
});