import { local, MAX_RECORDING_CHUNK_BYTES } from "@/platform";

const MAX_RECORDING_BYTES = 128 * 1024 * 1024;

/** The producer owns only pending compressed chunks. Rust owns the draft. */
export function createRecordingQueue(id: string, onFailure: (error: unknown) => void) {
  const pending: Blob[] = [];
  let work: Promise<void> | undefined;
  let pendingBytes = 0;
  let acceptedBytes = 0;
  let committed = 0;
  let halted = false;

  function abort() {
    halted = true;
    pending.length = 0;
  }

  function fail(error: unknown) {
    if (halted) return;
    abort();
    onFailure(error);
  }

  async function drain() {
    // Defer work until the single worker promise has been assigned.
    await Promise.resolve();
    try {
      for (let chunk = pending.shift(); chunk; chunk = pending.shift()) {
        await local.appendRecording(id, committed, chunk);
        committed++;
        pendingBytes -= chunk.size;
      }
    } catch (error) {
      fail(error);
    } finally {
      work = undefined;
    }
  }

  return {
    append(chunk: Blob) {
      if (halted || !chunk.size) return;
      if (pendingBytes + chunk.size > MAX_RECORDING_CHUNK_BYTES || acceptedBytes + chunk.size > MAX_RECORDING_BYTES) {
        fail("too_large");
        return;
      }
      pending.push(chunk);
      pendingBytes += chunk.size;
      acceptedBytes += chunk.size;
      work ??= drain();
    },
    abort,
    async finish() {
      await work;
      return committed;
    },
  };
}
