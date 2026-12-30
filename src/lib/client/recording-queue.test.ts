import { expect, it, vi } from "vitest";
import { local, MAX_RECORDING_CHUNK_BYTES } from "@/platform";
import { createRecordingQueue } from "./recording-queue";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  Channel: class {},
  convertFileSrc: vi.fn(),
}));

const id = "04a90af5-bf47-4d2e-8b4d-fc1ca724c857";

function chunkOfSize(size: number) {
  const blob = new Blob(["synthetic"]);
  // Exercise accounting without allocating hundreds of MiB in Vitest.
  Object.defineProperty(blob, "size", { value: size });
  return blob;
}

it("counts the in-flight write against 8 MiB and retains only its confirmed prefix after overflow", async () => {
  let acknowledge!: () => void;
  const append = vi.spyOn(local, "appendRecording").mockReturnValue(
    new Promise<void>((resolve) => {
      acknowledge = resolve;
    }),
  );
  try {
    const failed = vi.fn();
    const queue = createRecordingQueue(id, failed);
    const first = chunkOfSize(MAX_RECORDING_CHUNK_BYTES - 1);
    queue.append(first);
    await Promise.resolve();
    queue.append(chunkOfSize(1));
    expect(failed).not.toHaveBeenCalled();
    queue.append(chunkOfSize(1));
    queue.append(chunkOfSize(123));
    expect(failed).toHaveBeenCalledExactlyOnceWith("too_large");
    acknowledge();
    expect(await queue.finish()).toBe(1);
    expect(append).toHaveBeenCalledExactlyOnceWith(id, 0, first);
  } finally {
    append.mockRestore();
  }
});

it("allows 128 MiB in confirmed chunks, then rejects the next byte", async () => {
  const append = vi.spyOn(local, "appendRecording").mockResolvedValue(undefined);
  try {
    const failed = vi.fn();
    const queue = createRecordingQueue(id, failed);
    for (let count = 0; count < 16; count++) {
      queue.append(chunkOfSize(MAX_RECORDING_CHUNK_BYTES));
      expect(await queue.finish()).toBe(count + 1);
    }
    queue.append(chunkOfSize(1));
    expect(await queue.finish()).toBe(16);
    expect(failed).toHaveBeenCalledExactlyOnceWith("too_large");
    expect(append).toHaveBeenCalledTimes(16);
    expect(append).toHaveBeenLastCalledWith(id, 15, expect.any(Blob));
  } finally {
    append.mockRestore();
  }
});
