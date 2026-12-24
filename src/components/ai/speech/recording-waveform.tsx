"use client";

import { useEffect, useRef } from "react";
import { SPEECH_MAX_SECONDS } from "@/lib/ai/speech";

const SAMPLE_MS = 64;
const POINT_PITCH = 5;

/** Presentation only: consumes the same time-domain analyser as the editor. */
export function RecordingWaveform({ analyser }: { analyser?: AnalyserNode }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const target = canvas.current;
    const context = target?.getContext("2d");
    if (!target || !context) return;
    const samples = new Uint8Array(analyser?.fftSize ?? 256);
    // Only amplitude history, bounded by the existing recording limit (~38 KB).
    const history = new Float32Array(Math.ceil((SPEECH_MAX_SECONDS * 1000) / SAMPLE_MS) + 2);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const color = getComputedStyle(target);
    let width = 0,
      columns = 1,
      count = 0,
      smoothed = 0,
      resizeNeeded = true;
    let sampledAt = performance.now() - SAMPLE_MS,
      paintedAt = -Infinity,
      frame = 0;
    const resize = () => {
      const ratio = window.devicePixelRatio || 1;
      const nextWidth = target.clientWidth;
      if (
        width === nextWidth &&
        target.width === Math.round(nextWidth * ratio) &&
        target.height === Math.round(32 * ratio)
      )
        return;
      width = nextWidth;
      columns = Math.max(1, Math.floor((width - 2) / POINT_PITCH) + 1);
      target.width = Math.round(width * ratio);
      target.height = Math.round(32 * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      paintedAt = -Infinity;
    };
    // Keep bitmap writes outside ResizeObserver delivery to avoid size feedback.
    const observer = new ResizeObserver(() => {
      resizeNeeded = true;
    });
    observer.observe(target);
    const point = (x: number, level: number) => {
      const height = 2 + level * 26;
      context.beginPath();
      context.roundRect(x, 16 - height / 2, 2, height, 1);
      context.fill();
    };
    const draw = (now: number) => {
      if (resizeNeeded) {
        resizeNeeded = false;
        resize();
      }
      if (now - sampledAt >= SAMPLE_MS) {
        samples.fill(128);
        analyser?.getByteTimeDomainData(samples);
        let energy = 0;
        for (const sample of samples) energy += ((sample - 128) / 128) ** 2;
        const amplitude = Math.min(1, Math.sqrt(energy / samples.length) * 4);
        smoothed += (amplitude - smoothed) * (amplitude > smoothed ? 0.65 : 0.3);
        history[count % history.length] = smoothed;
        count++;
        sampledAt = now;
      }
      if (width > 0 && now - paintedAt >= (reduced.matches ? 500 : 0)) {
        const fraction = reduced.matches ? 0 : Math.min(1, (now - sampledAt) / SAMPLE_MS);
        const offset = Math.max(0, count - columns + fraction);
        context.clearRect(0, 0, width, 32);
        context.fillStyle = color.color;
        context.globalAlpha = 0.25;
        for (let index = 0; index < columns; index++) point(index * POINT_PITCH, 0);
        context.globalAlpha = 1;
        for (let index = Math.max(0, Math.floor(offset), count - history.length); index < count; index++) {
          const x = (index - offset) * POINT_PITCH;
          if (x < width) point(x, history[index % history.length]!);
        }
        // The live edge advances until full, then stays right while history slides left.
        point(Math.min(columns - 1, count - 1 + fraction) * POINT_PITCH, smoothed);
        const phase = count >= columns ? "scrolling" : "filling",
          filled = String(Math.min(count, columns));
        if (target.dataset.phase !== phase) target.dataset.phase = phase;
        if (target.dataset.filled !== filled) target.dataset.filled = filled;
        paintedAt = now;
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [analyser]);
  return <canvas ref={canvas} className="kakdela-recording-waveform" data-recording-waveform aria-hidden="true" />;
}
