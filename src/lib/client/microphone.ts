let owner: symbol | undefined;

/** The audio block, editor dictation and Chat share one capture in this window. */
export function reserveMicrophone() {
  if (owner) return undefined;
  const token = Symbol();
  owner = token;
  let pending = false;
  let released = false;
  let stream: MediaStream | undefined;

  const unlock = () => {
    if (owner === token) owner = undefined;
  };
  const stopTracks = (capture?: MediaStream) => {
    capture?.getTracks().forEach((track) => {
      track.onended = null;
      track.stop();
    });
  };

  return {
    async request(constraints: MediaStreamConstraints) {
      if (released || pending || stream) throw new DOMException("Capture unavailable", "InvalidStateError");
      pending = true;
      try {
        const capture = await navigator.mediaDevices.getUserMedia(constraints);
        if (released) {
          stopTracks(capture);
          throw new DOMException("Capture cancelled", "AbortError");
        }
        stream = capture;
        return capture;
      } finally {
        pending = false;
        // A permission prompt cannot be aborted. Hold the reservation until it
        // settles so a competing request cannot overlap the cancelled prompt.
        if (released) unlock();
      }
    },
    release() {
      if (released) return;
      released = true;
      stopTracks(stream);
      stream = undefined;
      if (!pending) unlock();
    },
  };
}

export const CAPTURE_MIME_TYPES = [
  "audio/webm;codecs=opus",
  "audio/mp4;codecs=mp4a.40.2",
  "audio/mp4",
  "audio/webm",
  "audio/ogg;codecs=opus",
];
