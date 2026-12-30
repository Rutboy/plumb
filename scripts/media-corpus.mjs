// Test-only fixtures. Adapted from KakDela lib/audio/media.test.ts at 3352679a.
// Run with Node 24, FFmpeg and ffprobe. Never package these tools with the fixtures.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  constants,
  statSync,
  copyFileSync,
  mkdirSync,
  openSync,
  closeSync,
  writeSync,
  ftruncateSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const root = resolve(args.find((arg) => !arg.startsWith("--")) || ".tooling/media-corpus");
mkdirSync(root, { recursive: true });
const dir = join(root, "fixtures");
// CI downloads a small corpus on each platform. Create large files only there.
if (args.includes("--limits-only")) {
  addLimits(dir);
  process.exit(0);
}
// Require a fresh directory, even when called manually.
mkdirSync(dir);
const cases = [];
const run = (...args) => execFileSync("ffmpeg", ["-nostdin", "-v", "error", ...args], { timeout: 60000 });
const source = (filter) => ["-f", "lavfi", "-i", filter];

function fixture(
  name,
  codecs,
  { video = "mpeg4", rate = 48000, channels = 1, preferred = -1, selected = 0, silent = false } = {},
) {
  const file = join(dir, name);
  const tones = codecs.map((_, i) => (silent ? 0 : [220, 880, 440][i]));
  const inputs = tones.flatMap((hz) =>
    source(hz ? `sine=frequency=${hz}:sample_rate=${rate}:duration=1` : `aevalsrc=0:s=${rate}:d=1`),
  );
  const options = codecs.flatMap((codec, i) => [
    "-map",
    String(i + Number(!!video)),
    "-c:a:" + i,
    codec,
    "-disposition:a:" + i,
    i === preferred ? "default" : "0",
  ]);
  run(
    ...(video ? source("color=s=32x32:r=2:d=3") : []),
    ...inputs,
    ...(video ? ["-map", "0", "-c:v", video] : []),
    ...options,
    "-threads",
    "1",
    "-ac",
    String(channels),
    file,
  );
  const { streams } = JSON.parse(
    execFileSync("ffprobe", ["-v", "error", "-show_streams", "-of", "json", file], { encoding: "utf8" }),
  );
  const audio = streams.filter((s) => s.codec_type === "audio");
  assert.equal(
    streams.some((s) => s.codec_type === "video"),
    !!video,
    name,
  );
  assert.deepEqual(
    audio.map((s) => s.codec_name),
    codecs.map((c) => c.replace(/^lib/, "").replace("mp3lame", "mp3")),
    name,
  );
  if (codecs.length > 1)
    assert.deepEqual(
      audio.map((s) => s.disposition.default),
      codecs.map((_, i) => Number(i === preferred)),
      name,
    );
  for (const [i, hz] of tones.entries()) {
    assert.equal(audio[i].channels, channels, name);
    assert.equal(Number(audio[i].sample_rate), rate, name);
    // Verify the fixture independently. Plumb's output must be tested separately.
    const pcm = run("-i", file, "-map", "0:a:" + i, "-ac", "1", "-ar", "16000", "-f", "s16le", "pipe:1");
    assert.ok(Math.abs(pcm.length / 32000 - 1) < 0.1, name);
    let crossings = 0;
    for (let n = 8000; n < 24000; n += 2) if (pcm.readInt16LE(n - 2) <= 0 && pcm.readInt16LE(n) > 0) crossings++;
    assert.ok(Math.abs(crossings * 2 - hz) < 6, name + " " + crossings * 2 + " Hz");
  }
  cases.push({
    name,
    defaults: audio.map((s) => s.disposition.default),
    codecs: audio.map((s) => s.codec_name),
    tones,
    selected,
    expectedHz: tones[selected] ?? null,
  });
}

fixture("tail.mp4", ["aac"], { rate: 44100, channels: 2 });
fixture("camera.mov", ["alac"]);
fixture("capture.webm", ["libopus"], { video: "libvpx" });
fixture("lossless.mkv", ["flac"]);
fixture("legacy.avi", ["libmp3lame"]);
fixture("voice.wav", ["pcm_s16le"], { video: null, rate: 16000 });
fixture("voice.ogg", ["libvorbis"], { video: null });
fixture("surround.mp4", ["ac3"], { channels: 6 });
fixture("enhanced.mp4", ["eac3"], { channels: 2 });
fixture("second.mp4", ["aac", "aac"], { preferred: 1, selected: 1 });
fixture("first.mov", ["adpcm_ima_qt", "aac", "alac"], { preferred: 0, selected: 1 });
fixture("fallback.mov", ["adpcm_ima_qt", "aac"], { preferred: 0, selected: 1 });
fixture("unsupported.mov", ["adpcm_ima_qt"], { selected: null });
fixture("no-audio.mp4", [], { selected: null });
fixture("silence.mp4", ["aac"], { silent: true });
copyFileSync(join(dir, "voice.wav"), join(dir, "false.mp4"));
const bytes = readFileSync(join(dir, "tail.mp4"));
writeFileSync(join(dir, "truncated.mp4"), bytes.subarray(0, bytes.length >> 1));
const mdat = bytes.indexOf("mdat");
assert.ok(mdat >= 4);
bytes.fill(0, mdat + 4, mdat - 4 + bytes.readUInt32BE(mdat - 4));
writeFileSync(join(dir, "damaged.mp4"), bytes);
const mkv = readFileSync(join(dir, "lossless.mkv"));
const duration = mkv.indexOf(Buffer.from([0x44, 0x89, 0x88]));
assert.ok(duration > 0);
mkv.writeDoubleBE(100, duration + 3);
writeFileSync(join(dir, "short-metadata.mkv"), mkv);
// Exercise the pre-existing Chat format suite using the same synthetic signals.
for (const [source, ext] of [
  ["voice.wav", "wav"],
  ["voice.ogg", "ogg"],
  ["capture.webm", "webm"],
  ["tail.mp4", "mp4"],
  ["camera.mov", "mov"],
])
  copyFileSync(join(dir, source), join(dir, "sample." + ext));
copyFileSync(join(dir, "no-audio.mp4"), join(dir, "silent.mp4"));
for (const [ext, codec] of [
  ["mp3", "libmp3lame"],
  ["flac", "flac"],
  ["m4a", "aac"],
  ["aac", "aac"],
]) {
  run("-i", join(dir, "voice.wav"), "-c:a", codec, join(dir, "sample." + ext));
}

if (args.includes("--limits")) addLimits(dir);
function addLimits(dir) {
  const sizeOfTail = statSync(join(dir, "tail.mp4")).size;
  // Opt in on a disposable volume. Truncation may allocate space on some filesystems.
  for (const delta of [-1, 0, 1]) {
    // A top-level free box extends the file without changing the decodable signal.
    const mp4 = join(dir, `one-gib-${delta}.mp4`);
    copyFileSync(join(dir, "tail.mp4"), mp4, constants.COPYFILE_EXCL);
    const size = 2 ** 30 + delta;
    const free = Buffer.alloc(8);
    free.writeUInt32BE(size - sizeOfTail);
    free.write("free", 4);
    const media = openSync(mp4, "r+");
    try {
      assert.equal(writeSync(media, free, 0, 8, sizeOfTail), 8);
      ftruncateSync(media, size);
    } finally {
      closeSync(media);
    }
    const wav = readFileSync(join(dir, "voice.wav"));
    const data = wav.indexOf("data");
    assert.ok(data > 0);
    const length = (10800 * 16000 + delta) * 2;
    wav.writeUInt32LE(length + data, 4);
    wav.writeUInt32LE(length, data + 4);
    const file = join(dir, `three-hours-${delta}.wav`);
    writeFileSync(file, wav, { flag: "wx" });
    const fd = openSync(file, "r+");
    try {
      ftruncateSync(fd, data + 8 + length);
    } finally {
      closeSync(fd);
    }
  }
}
writeFileSync(join(dir, "cases.json"), JSON.stringify(cases, null, 2) + "\n");
console.log(dir);
