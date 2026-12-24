import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RecordingWaveform } from "./recording-waveform";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([false, true])(
  "fills from left, scrolls a bounded history and follows analyser silence (reduced: %s)",
  (reduced) => {
    const context = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      roundRect: vi.fn(),
      fill: vi.fn(),
      fillStyle: "",
      globalAlpha: 1,
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(102);
    vi.spyOn(performance, "now").mockReturnValue(0);
    vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe = vi.fn();
        disconnect = disconnect;
      },
    );
    let next: FrameRequestCallback = () => {},
      loud = false;
    const cancel = vi.fn(),
      sample = vi.fn((data: Uint8Array) => data.fill(loud ? 160 : 128));
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      next = callback;
      return 7;
    });
    vi.stubGlobal("cancelAnimationFrame", cancel);
    const view = render(
      <RecordingWaveform analyser={{ fftSize: 256, getByteTimeDomainData: sample } as unknown as AnalyserNode} />,
    );
    const canvas = view.container.querySelector("canvas")!;
    for (let time = 0; time <= 512; time += 16) next(time);
    expect(canvas.dataset.phase).toBe("filling");
    expect(Number(canvas.dataset.filled)).toBeLessThan(21);
    expect(context.roundRect.mock.calls.length).toBeGreaterThan(0);
    expect(Math.max(...context.roundRect.mock.calls.map((call) => call[3]))).toBe(2);
    context.roundRect.mockClear();
    loud = true;
    for (let time = 528; time <= 2048; time += 16) next(time);
    expect(canvas.dataset.phase).toBe("scrolling");
    expect(canvas.dataset.filled).toBe("21");
    expect(Math.max(...context.roundRect.mock.calls.map((call) => call[3]))).toBeGreaterThan(20);
    loud = false;
    for (let time = 2064; time <= 7168; time += 16) next(time);
    context.roundRect.mockClear();
    for (let time = 7184; time <= 7808; time += 16) next(time);
    expect(context.roundRect.mock.calls.length).toBeGreaterThan(0);
    expect(Math.max(...context.roundRect.mock.calls.map((call) => call[3]))).toBeLessThan(2.1);
    expect(sample.mock.calls.length).toBeLessThanOrEqual(124);
    if (reduced) expect(context.clearRect.mock.calls.length).toBeLessThanOrEqual(17);
    view.unmount();
    expect(cancel).toHaveBeenCalledWith(7);
    expect(disconnect).toHaveBeenCalledOnce();
  },
);
