import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, it, vi } from "vitest";
import { local, MAX_RECORDING_CHUNK_BYTES } from "./platform";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  Channel: class {},
  convertFileSrc: vi.fn(),
}));

const id = "04a90af5-bf47-4d2e-8b4d-fc1ca724c857";

beforeEach(() => vi.mocked(invoke).mockReset());

it("sends a raw UUID and unsigned LE sequence followed by exactly the fragment bytes and waits for commit", async () => {
  let acknowledge!: () => void;
  vi.mocked(invoke).mockReturnValueOnce(
    new Promise<void>((resolve) => {
      acknowledge = resolve;
    }),
  );
  const committed = vi.fn();
  const appended = local.appendRecording(id, 0xfedcba98, new Blob([new Uint8Array([0, 0xff, 0x80])])).then(committed);
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  const [command, body] = vi.mocked(invoke).mock.calls[0];
  expect(command).toBe("append_recording");
  expect(body).toBeInstanceOf(Uint8Array);
  const bytes = body as Uint8Array;
  expect(new TextDecoder().decode(bytes.subarray(0, 36))).toBe(id);
  expect([...bytes.subarray(36)]).toEqual([0x98, 0xba, 0xdc, 0xfe, 0, 0xff, 0x80]);
  expect(committed).not.toHaveBeenCalled();
  acknowledge();
  await appended;
  expect(committed).toHaveBeenCalledOnce();
});

it("resolves native metadata and cancellation through id-only commands", async () => {
  const attachment = { id, kind: "audio", name: "test.m4a" };
  vi.mocked(invoke).mockResolvedValueOnce(id).mockResolvedValueOnce(attachment).mockResolvedValueOnce(false);
  expect(await local.beginRecording("m4a")).toBe(id);
  expect(await local.saveRecording(id)).toBe(attachment);
  expect(await local.downloadRecording(id)).toBe(false);
  await local.discardRecording(id);
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ["begin_recording", { extension: "m4a" }],
    ["save_recording", { id }],
    ["download_recording", { id }],
    ["discard_recording", { id }],
  ]);
});

it("rejects malformed or oversized fragments before invoking or reading bytes", async () => {
  const data = new Blob(["x"]);
  const read = vi.spyOn(data, "arrayBuffer");
  await expect(local.appendRecording("x".repeat(36), 0, data)).rejects.toBe("invalid");
  await expect(local.appendRecording(id, -1, data)).rejects.toBe("invalid");
  await expect(local.appendRecording(id, 0x100000000, data)).rejects.toBe("invalid");
  await expect(local.appendRecording(id, 0.1, data)).rejects.toBe("invalid");
  await expect(local.appendRecording(id, 0, new Blob())).rejects.toBe("audio_invalid");
  Object.defineProperty(data, "size", { value: MAX_RECORDING_CHUNK_BYTES + 1 });
  await expect(local.appendRecording(id, 0, data)).rejects.toBe("too_large");
  expect(invoke).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});
