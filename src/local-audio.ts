import { localizedError, type Message, tFor } from "./i18n";
import { confirmAction } from "./confirm-action";
import { parseManagedAudioHref } from "./lib/audio/markdown";
import {
  MAX_RECORDING_SECONDS,
  type AudioBlockSession,
  type AudioBlockSnapshot,
} from "./lib/editor/kakdela-editor/feature/audio/types";
import { attachmentHref, local } from "./platform";
import type { Attachment, Language } from "./model";
import { CAPTURE_MIME_TYPES, reserveMicrophone } from "./lib/client/microphone";
import { createRecordingQueue } from "./lib/client/recording-queue";

const importErrors: Readonly<Record<string, Message>> = {
  audio_invalid: "Could not process this file. Try another file.",
  audio_unsupported: "This audio codec is not supported",
  audio_no_track: "This video has no audio track",
  audio_timeout: "Audio import timed out. Try again.",
  too_large: "The file exceeds the audio import limits",
};

export function createLocalAudio(
  src: string,
  persist: (href: string, label?: string) => boolean,
  language: Language,
  setBusy: (busy: boolean) => void,
): AudioBlockSession {
  const t = tFor(language);
  let state: AudioBlockSnapshot = { src, phase: src ? "ready" : "empty", elapsed: 0 };
  const listeners = new Set<() => void>();
  let recorder: MediaRecorder | undefined;
  let draft:
    | { id: string; queue: ReturnType<typeof createRecordingQueue>; chunks: number; applied: boolean }
    | undefined;
  let microphone: ReturnType<typeof reserveMicrophone>;
  let stopWatchingStartup: (() => void) | undefined;
  let draftAction: Promise<void> | undefined;
  let interruption: string | undefined;
  let stopping = false;
  let destroyed = false;
  let discarding = false;
  let importing: { id: string; previous: AudioBlockSnapshot } | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let started: number | undefined;
  let recorded = 0;
  const update = (patch: Partial<AudioBlockSnapshot>) => {
    state = { ...state, ...patch };
    setBusy(["requesting", "recording", "paused", "uploading", "importing", "upload-error"].includes(state.phase));
    listeners.forEach((listener) => listener());
  };
  function apply(file: Attachment, label?: string) {
    if (file.kind !== "audio") throw new Error(t("Could not load audio"));
    const href = attachmentHref(file);
    if (!parseManagedAudioHref(href)) throw new Error(t("Could not load audio"));
    const previous = state;
    let applied = false;
    update({ src: href, phase: "ready", error: undefined });
    try {
      applied = label === undefined ? persist(href) : persist(href, label);
      return applied;
    } finally {
      if (!applied && !destroyed) update(previous);
    }
  }
  async function confirmReplacement() {
    const previous = state;
    const accepted = await confirmAction(
      t("Discard this recording?"),
      t("Replace audio"),
      t("You cannot undo this action."),
    );
    return accepted && !destroyed && previous === state;
  }
  async function importAudio(load: (operation: string) => Promise<Attachment[]>, useFileName = false) {
    if (destroyed || importing || draftAction || !["empty", "ready", "upload-error"].includes(state.phase)) return;
    if (draft && !(await confirmReplacement())) return;
    const operation = { id: crypto.randomUUID(), previous: state };
    importing = operation;
    update({ phase: "importing", error: undefined });
    try {
      const files = await load(operation.id);
      if (importing !== operation) return;
      if (files.length > 1) throw new Error(t("Could not load audio"));
      const [file] = files;
      if (!file) {
        update(operation.previous);
      } else if (!apply(file, useFileName ? file.name : undefined)) {
        update({ ...operation.previous, error: t("Could not save your changes") });
      } else if (draft) {
        draft.applied = true;
        importing = undefined;
        await upload();
      }
      if (importing === operation) importing = undefined;
    } catch (error) {
      // Apply may fail after the native operation succeeds. Always respect a
      // newer operation or a destroyed session, including late rejections.
      if (destroyed || importing !== operation) return;
      importing = undefined;
      if (error === "audio_cancelled") {
        update(operation.previous);
        return;
      }
      let message = t("Could not load audio");
      if (typeof error === "string") {
        message = Object.hasOwn(importErrors, error) ? t(importErrors[error]) : localizedError(error, t);
      }
      update({ ...operation.previous, error: message });
    }
  }
  function cancelImport() {
    const operation = importing;
    if (!operation) return;
    importing = undefined;
    if (!destroyed) update(operation.previous);
    // Retire locally even if native cancellation races completion or fails.
    void local.cancelAudioImport(operation.id).catch(() => undefined);
  }
  function recordingError(error: unknown, fallback: Message) {
    if (error === "too_large") return t("Recording storage limit reached");
    if (error === "audio_invalid") return t("Could not load audio");
    if (error instanceof DOMException) {
      if (error.name === "NotAllowedError" || error.name === "SecurityError") return t("Microphone access denied");
      if (error.name === "NotFoundError") return t("Microphone not found");
      if (error.name === "NotReadableError") return t("Microphone unavailable");
    }
    if (error === "conflict" || error === "file") return localizedError(error, t);
    return t(fallback);
  }
  async function discard(current: NonNullable<typeof draft>) {
    await local.discardRecording(current.id);
    if (draft === current) draft = undefined;
  }
  function upload() {
    const current = draft;
    if (!current || destroyed || importing || draftAction) return Promise.resolve();
    update({ phase: "uploading", error: undefined });
    draftAction = (async () => {
      try {
        if (current.chunks && !current.applied) {
          const attachment = await local.saveRecording(current.id);
          if (destroyed) return;
          if (!apply(attachment)) throw new Error(t("Could not save your changes"));
          current.applied = true;
        }
        await discard(current);
        if (!destroyed) update({ phase: state.src ? "ready" : "empty", canDownloadDraft: false });
      } catch (error) {
        if (!destroyed) {
          update({
            phase: "upload-error",
            error:
              error === "too_large"
                ? t("The recording exceeds 3 hours or 120 MiB. Download the recoverable audio.")
                : recordingError(error, "Could not save your changes"),
            canDownloadDraft: current.chunks > 0 && !current.applied,
          });
        }
      }
    })().finally(() => {
      draftAction = undefined;
    });
    return draftAction;
  }
  function closeStream() {
    stopWatchingStartup?.();
    stopWatchingStartup = undefined;
    microphone?.release();
    microphone = undefined;
  }
  function detachRecorder(active: MediaRecorder) {
    active.ondataavailable = null;
    active.onstop = null;
    active.onerror = null;
    recorder = undefined;
  }
  async function finalize(active: MediaRecorder) {
    if (recorder !== active) return;
    const current = draft;
    detachRecorder(active);
    stopClock();
    closeStream();
    if (!current || destroyed) return;
    update({ phase: "uploading", elapsed: Math.min(Math.floor(recorded / 1000), MAX_RECORDING_SECONDS) });
    current.chunks = await current.queue.finish();
    if (destroyed) return;
    if (current.chunks && interruption) {
      update({ phase: "upload-error", error: interruption, canDownloadDraft: true });
    } else {
      await upload();
      if (!destroyed && !current.chunks && !draft) update({ error: interruption ?? t("Could not record audio") });
    }
  }
  function stopClock() {
    if (started !== undefined) recorded += performance.now() - started;
    started = undefined;
    clearInterval(timer);
    timer = undefined;
  }
  function finish() {
    const active = recorder;
    if (!active || stopping || active.state === "inactive") return;
    stopping = true;
    stopClock();
    update({ phase: "uploading", elapsed: Math.min(Math.floor(recorded / 1000), MAX_RECORDING_SECONDS) });
    try {
      // The stop event follows the final dataavailable, even when paused.
      active.stop();
    } catch {
      interruption ??= t("Could not record audio");
      void finalize(active);
    }
  }
  function interrupt(message: string) {
    interruption ??= message;
    finish();
  }
  function startClock() {
    started = performance.now();
    timer = setInterval(() => {
      if (started === undefined) return;
      const elapsed = Math.floor((recorded + performance.now() - started) / 1000);
      if (elapsed !== state.elapsed) update({ elapsed: Math.min(elapsed, MAX_RECORDING_SECONDS) });
      if (elapsed >= MAX_RECORDING_SECONDS) finish();
    }, 250);
  }
  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async record() {
      if (destroyed || state.phase !== "empty" || document.hidden) return;
      const lease = reserveMicrophone();
      if (!lease) {
        update({ error: t("Another recording is using the microphone") });
        return;
      }
      microphone = lease;
      let hiddenDuringStart = false;
      const onHidden = () => {
        if (!document.hidden || microphone !== lease) return;
        hiddenDuringStart = true;
        closeStream();
      };
      document.addEventListener("visibilitychange", onHidden);
      stopWatchingStartup = () => document.removeEventListener("visibilitychange", onHidden);
      recorded = 0;
      stopping = false;
      interruption = undefined;
      update({ phase: "requesting", elapsed: 0, error: undefined });
      try {
        const mimeType = CAPTURE_MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
        if (!mimeType) throw new Error();
        // Keep this request in the initiating click. Native draft creation may
        // take time and must never precede the user-activated permission call.
        const stream = await lease.request({ audio: true });
        if (destroyed) return;
        if (hiddenDuringStart || document.hidden) {
          closeStream();
          update({ phase: "empty" });
          return;
        }
        const tracks = stream.getTracks();
        const lost = () => {
          if (microphone !== lease) return;
          interrupt(t("Microphone unavailable"));
          if (!recorder) closeStream();
        };
        tracks.forEach((track) => {
          track.onended = lost;
        });
        if (tracks.some((track) => track.readyState === "ended")) throw new DOMException("", "NotReadableError");
        const active = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64_000 });
        const type = active.mimeType || mimeType;
        const extension = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm";
        const id = await local.beginRecording(extension);
        if (destroyed) {
          await local.discardRecording(id);
          return;
        }
        draft = {
          id,
          queue: createRecordingQueue(id, (error) => interrupt(recordingError(error, "Could not record audio"))),
          chunks: 0,
          applied: false,
        };
        if (hiddenDuringStart || document.hidden) {
          closeStream();
          // The native command may finish after the microphone is released.
          // Retire its empty draft before enabling another start in this block.
          await upload();
          return;
        }
        if (interruption || tracks.some((track) => track.readyState === "ended"))
          throw new DOMException("", "NotReadableError");
        const queue = draft.queue;
        recorder = active;
        active.ondataavailable = ({ data }) => queue.append(data);
        active.onstop = () => {
          if (!stopping) interruption ??= t("Could not record audio");
          void finalize(active);
        };
        active.onerror = () => interrupt(t("Could not record audio"));
        stopWatchingStartup?.();
        stopWatchingStartup = undefined;
        active.start(1000);
        startClock();
        update({ phase: "recording" });
      } catch (error) {
        if (destroyed) return;
        closeStream();
        if (recorder) detachRecorder(recorder);
        if (draft) {
          interruption = recordingError(error, "Could not record audio");
          await upload();
          if (!destroyed && !draft) update({ error: interruption });
        } else {
          update({
            phase: "empty",
            error: hiddenDuringStart ? undefined : recordingError(error, "Could not record audio"),
          });
        }
      }
    },
    pause() {
      if (recorder?.state !== "recording" || started === undefined || stopping) return;
      try {
        recorder.pause();
        stopClock();
        update({ phase: "paused", elapsed: Math.min(Math.floor(recorded / 1000), MAX_RECORDING_SECONDS) });
      } catch {
        interrupt(t("Could not record audio"));
      }
    },
    resume() {
      if (recorder?.state !== "paused" || stopping) return;
      try {
        recorder.resume();
        startClock();
        update({ phase: "recording" });
      } catch {
        interrupt(t("Could not record audio"));
      }
    },
    finish,
    drop: (ticket) => importAudio((operation) => local.importDrop(ticket, true, operation), true),
    pick: () => importAudio((operation) => local.pickAttachments("audio", operation)),
    cancelImport,
    retryUpload: () => (state.phase === "upload-error" ? upload() : Promise.resolve()),
    downloadDraft() {
      if (!draft || destroyed || importing || draftAction || !state.canDownloadDraft) return;
      const { id } = draft;
      update({ downloadingDraft: true });
      draftAction = local
        .downloadRecording(id)
        .then(() => {})
        .catch((error: unknown) => {
          if (!destroyed) update({ error: recordingError(error, "Could not load audio") });
        })
        .finally(() => {
          draftAction = undefined;
          if (!destroyed) update({ downloadingDraft: false });
        });
      return draftAction;
    },
    confirmDiscard(retry) {
      if (discarding || state.phase === "ready" || (!draft && state.phase === "empty")) return true;
      if (draftAction) return false;
      const { phase } = state;
      const source = draft;
      const operation = importing;
      void confirmAction(
        t(operation ? "Cancel audio import?" : "Discard this recording?"),
        t(operation ? "Cancel import" : "Delete"),
        t(operation ? "You can choose or drop the file again." : "You cannot undo this action."),
      ).then((accepted) => {
        if (
          !accepted ||
          destroyed ||
          draftAction ||
          phase !== state.phase ||
          source !== draft ||
          importing !== operation
        )
          return;
        if (operation) cancelImport();
        // The editor filters transactions synchronously. Authorize only this retry.
        discarding = true;
        try {
          retry();
        } finally {
          discarding = false;
        }
      });
      return false;
    },
    destroy() {
      destroyed = true;
      cancelImport();
      stopClock();
      const active = recorder;
      if (active) {
        detachRecorder(active);
        try {
          if (active.state !== "inactive") active.stop();
        } catch {
          // Still release the tracks if the recorder has already failed.
        }
      }
      closeStream();
      const current = draft;
      if (current) {
        current.queue.abort();
        void Promise.all([current.queue.finish(), draftAction])
          .then(async () => {
            if (draft === current) await discard(current);
          })
          .catch(() => undefined);
      }
      setBusy(false);
      listeners.clear();
    },
  };
}
