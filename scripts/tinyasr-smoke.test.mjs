import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { microphoneSample } from "./tinyasr-smoke.mjs";

test("the virtual microphone plays one WAV phrase and stops during trailing silence", () => {
  const root = mkdtempSync(join(tmpdir(), "plumb-speech-"));
  const wav = join(root, "ru.wav");
  const text = join(root, "ru.txt");
  const output = join(root, "tinyasr-mic-test.wav");
  // One second of synthetic frames, with an odd-length metadata chunk before fmt.
  const frames = Buffer.alloc(32000, 5);
  const input = Buffer.alloc(56 + frames.length);
  input.write("RIFF", 0);
  input.writeUInt32LE(input.length - 8, 4);
  input.write("WAVEJUNK", 8);
  input.writeUInt32LE(3, 16);
  input.write("abc", 20);
  input.write("fmt ", 24);
  input.writeUInt32LE(16, 28);
  input.writeUInt16LE(1, 32);
  input.writeUInt16LE(1, 34);
  input.writeUInt32LE(16000, 36);
  input.writeUInt32LE(32000, 40);
  input.writeUInt16LE(2, 44);
  input.writeUInt16LE(16, 46);
  input.write("data", 48);
  input.writeUInt32LE(frames.length, 52);
  frames.copy(input, 56);
  writeFileSync(wav, input);
  writeFileSync(text, "Готово, весь текст!");
  try {
    const sample = microphoneSample(root, root, "test");
    const padded = readFileSync(output);
    assert.deepEqual(sample, { path: output, expected: ["готово", "весь", "текст"], seconds: 3 });
    assert.equal(padded.readUInt32LE(4), padded.length - 8);
    assert.equal(padded.readUInt32LE(40), padded.length - 44);
    assert.deepEqual(padded.subarray(44), Buffer.concat([Buffer.alloc(16000), frames, Buffer.alloc(128000)]));
  } finally {
    unlinkSync(wav);
    unlinkSync(text);
    try {
      unlinkSync(output);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    rmdirSync(root);
  }
});
