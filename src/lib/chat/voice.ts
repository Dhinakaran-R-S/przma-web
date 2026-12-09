/**
 * voice.ts
 * ────────
 * Recording a voice note in the browser (MediaRecorder), to send as a chat file with `voice: true` and its
 * length in `durationMs` (sendMessage / sendCircleMessage, API sheet rows 15 and 78).
 */

/** Longest voice note, so a forgotten recording does not run for ever. */
export const MAX_VOICE_MS = 5 * 60_000;

export interface Recording {
  /** Stops and returns the recording. */
  stop(): Promise<{ file: File; durationMs: number }>;
  /** Stops and throws the recording away. */
  cancel(): void;
}

export const canRecord = (): boolean =>
  typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';

const TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];

const extensionOf = (mime: string) => (mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm');

/** Asks for the microphone (the browser shows its own permission prompt) and starts recording. */
export async function startRecording(): Promise<Recording> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    const name = (err as { name?: string })?.name;
    throw new Error(
      name === 'NotAllowedError' || name === 'SecurityError'
        ? 'The microphone is blocked. Allow it in the browser’s address bar, then try again.'
        : name === 'NotFoundError'
          ? 'No microphone was found on this device.'
          : 'The microphone could not be started.'
    );
  }
  const type = TYPES.find((t) => MediaRecorder.isTypeSupported?.(t));
  const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };
  const startedAt = performance.now();
  recorder.start();
  const release = () => stream.getTracks().forEach((t) => t.stop());

  return {
    stop: () =>
      new Promise((resolve, reject) => {
        recorder.onerror = () => {
          release();
          reject(new Error('The recording failed.'));
        };
        recorder.onstop = () => {
          release();
          const durationMs = Math.round(performance.now() - startedAt);
          const mime = (recorder.mimeType || type || 'audio/webm').split(';')[0];
          if (chunks.length === 0) return reject(new Error('Nothing was recorded.'));
          const file = new File(chunks, `voice-${Date.now()}.${extensionOf(mime)}`, { type: mime });
          resolve({ file, durationMs });
        };
        try {
          recorder.stop();
        } catch {
          release();
          reject(new Error('The recording had already stopped.'));
        }
      }),
    cancel: () => {
      recorder.onstop = null;
      recorder.ondataavailable = null;
      try {
        recorder.stop();
      } catch {
        /* already stopped */
      }
      release();
    },
  };
}

/** 0:07, 1:32 */
export const clockText = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
