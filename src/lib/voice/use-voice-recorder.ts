"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  MAX_RECORDING_SECONDS,
  classifyRecorderError,
  measureRecordingDurationMs,
  monotonicNow,
  pickSupportedMimeType,
  type RecorderFailureKind,
} from "@/lib/voice/media";
import {
  transcribeAudio,
  type TranscribeErrorCode,
  type TranscribeFailure,
  type TranscribeResult,
} from "@/lib/voice/transcribe";

export type RecorderState =
  | "idle"
  | "requesting"
  | "recording"
  | "transcribing"
  | "error";

export type VoiceRecorderErrorCode =
  | RecorderFailureKind
  | Exclude<TranscribeErrorCode, "empty_transcript">
  | "no_speech";

export interface VoiceRecorderError {
  code: VoiceRecorderErrorCode;
  message: string;
}

export interface RecordedAudio {
  blob: Blob;
  mimeType: string;
  durationMs: number;
}

export interface UseVoiceRecorderOptions {
  /** Auto-stop after this many seconds. Defaults to 30. */
  maxSeconds?: number;
  /** Called once with the finished recording after stop (manual or auto). */
  onComplete?: (audio: RecordedAudio) => void;
  /** Called with transcribed text when built-in transcription succeeds. */
  onTranscript?: (text: string) => void;
  /** Called when the microphone or MediaRecorder cannot be used. */
  onError?: (kind: RecorderFailureKind) => void;
  /** Called when built-in transcription fails. */
  onTranscribeError?: (failure: TranscribeFailure) => void;
  /**
   * Whether the hook transcribes stopped recordings via `transcribeAudio`.
   * Defaults to `true` when `onTranscript` is provided or `onComplete` is omitted,
   * and `false` when only `onComplete` is provided.
   */
  autoTranscribe?: boolean;
}

export interface UseVoiceRecorder {
  state: RecorderState;
  elapsedSeconds: number;
  transcript: string | null;
  error: VoiceRecorderError | null;
  start: () => Promise<void>;
  stop: () => void;
  cancel: () => void;
  clearError: () => void;
}

const RECORDER_ERROR_MESSAGES: Record<RecorderFailureKind | "no_speech", string> = {
  permission_denied:
    "Microphone access was denied. Please allow microphone permissions or type your message.",
  no_microphone:
    "No microphone was detected. Please connect a microphone or type your message.",
  unsupported:
    "Voice recording is not supported in this browser. Please type your message instead.",
  recording_failed:
    "Could not record audio. Please try again or type your message.",
  no_speech:
    "No speech detected. Please try speaking again or type your message.",
};

function isRecordingSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function" &&
    typeof MediaRecorder !== "undefined"
  );
}

function releaseStream(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => {
    try {
      track.stop();
    } catch {
      // Track already stopped.
    }
  });
}

/**
 * Tap-to-start / tap-to-stop MediaRecorder hook used by the Gemini
 * transcription fallback. Always releases microphone tracks after stopping.
 */
export function useVoiceRecorder({
  maxSeconds = MAX_RECORDING_SECONDS,
  onComplete,
  onTranscript,
  onError,
  onTranscribeError,
  autoTranscribe,
}: UseVoiceRecorderOptions = {}): UseVoiceRecorder {
  const effectiveMaxSeconds =
    Number.isFinite(maxSeconds) && maxSeconds > 0
      ? maxSeconds
      : MAX_RECORDING_SECONDS;
  const shouldTranscribe =
    autoTranscribe ?? (Boolean(onTranscript) || !onComplete);

  const [state, setState] = useState<RecorderState>("idle");
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [transcript, setTranscript] = useState<string | null>(null);
  const [error, setError] = useState<VoiceRecorderError | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef<number | null>(null);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const autoStopRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transcribeAbortRef = useRef<AbortController | null>(null);
  const sessionIdRef = useRef(0);
  const cancelledRef = useRef(false);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const onCompleteRef = useRef(onComplete);
  const onTranscriptRef = useRef(onTranscript);
  const onErrorRef = useRef(onError);
  const onTranscribeErrorRef = useRef(onTranscribeError);
  const shouldTranscribeRef = useRef(shouldTranscribe);

  useEffect(() => {
    onCompleteRef.current = onComplete;
    onTranscriptRef.current = onTranscript;
    onErrorRef.current = onError;
    onTranscribeErrorRef.current = onTranscribeError;
    shouldTranscribeRef.current = shouldTranscribe;
  }, [onComplete, onTranscript, onError, onTranscribeError, shouldTranscribe]);

  const clearTimers = useCallback(() => {
    if (tickRef.current) {
      clearInterval(tickRef.current);
      tickRef.current = null;
    }
    if (autoStopRef.current) {
      clearTimeout(autoStopRef.current);
      autoStopRef.current = null;
    }
  }, []);

  const cleanupMedia = useCallback(() => {
    clearTimers();
    releaseStream(streamRef.current);
    streamRef.current = null;
    recorderRef.current = null;
    chunksRef.current = [];
    startedAtRef.current = null;
  }, [clearTimers]);

  const cleanup = useCallback(() => {
    transcribeAbortRef.current?.abort();
    transcribeAbortRef.current = null;
    cleanupMedia();
    busyRef.current = false;
  }, [cleanupMedia]);

  const clearError = useCallback(() => {
    setError(null);
    setState((current) => (current === "error" ? "idle" : current));
  }, []);

  const fail = useCallback(
    (kind: RecorderFailureKind) => {
      cleanup();
      if (!mountedRef.current) return;
      setError({ code: kind, message: RECORDER_ERROR_MESSAGES[kind] });
      setState("error");
      setElapsedSeconds(0);
      onErrorRef.current?.(kind);
    },
    [cleanup],
  );

  const runTranscription = useCallback(
    async (audio: RecordedAudio, sessionId: number) => {
      const controller = new AbortController();
      transcribeAbortRef.current = controller;
      setState("transcribing");

      let result: TranscribeResult;
      try {
        result = await transcribeAudio(audio.blob, {
          mimeType: audio.mimeType,
          durationMs: audio.durationMs > 0 ? audio.durationMs : undefined,
          signal: controller.signal,
        });
      } catch {
        result = {
          ok: false,
          error: "unknown",
          message:
            "Voice transcription failed. Please try again or type your message.",
        };
      }

      if (
        controller.signal.aborted ||
        !mountedRef.current ||
        sessionIdRef.current !== sessionId
      ) {
        return;
      }

      transcribeAbortRef.current = null;
      busyRef.current = false;

      if (result.ok) {
        const text = result.text.trim();
        if (!text) {
          const emptyFailure: TranscribeFailure = {
            ok: false,
            error: "empty_transcript",
            message: RECORDER_ERROR_MESSAGES.no_speech,
            status: result.status,
          };
          setError({
            code: "no_speech",
            message: emptyFailure.message,
          });
          setState("error");
          onTranscribeErrorRef.current?.(emptyFailure);
          return;
        }

        setTranscript(text);
        setError(null);
        setState("idle");
        onTranscriptRef.current?.(text);
        return;
      }

      const code: VoiceRecorderErrorCode =
        result.error === "empty_transcript" ? "no_speech" : result.error;
      setError({
        code,
        message: result.message,
      });
      setState("error");
      onTranscribeErrorRef.current?.(result);
    },
    [],
  );

  const stop = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== "recording") return;
    clearTimers();
    try {
      recorder.stop();
    } catch {
      fail("recording_failed");
    }
  }, [clearTimers, fail]);

  const cancel = useCallback(() => {
    sessionIdRef.current += 1;
    cancelledRef.current = true;
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        // Ignore; cleanup below releases the microphone.
      }
    }
    cleanup();
    if (mountedRef.current) {
      setError(null);
      setState("idle");
      setElapsedSeconds(0);
    }
  }, [cleanup]);

  const start = useCallback(async () => {
    if (busyRef.current) return;

    if (!isRecordingSupported()) {
      fail("unsupported");
      return;
    }

    const sessionId = ++sessionIdRef.current;
    busyRef.current = true;
    cancelledRef.current = false;
    setError(null);
    setTranscript(null);
    setState("requesting");
    setElapsedSeconds(0);

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      if (
        sessionIdRef.current !== sessionId ||
        cancelledRef.current ||
        !mountedRef.current
      ) {
        return;
      }
      fail(classifyRecorderError(err));
      return;
    }

    if (
      sessionIdRef.current !== sessionId ||
      cancelledRef.current ||
      !mountedRef.current
    ) {
      releaseStream(stream);
      return;
    }

    streamRef.current = stream;
    const preferredMime = pickSupportedMimeType();

    let recorder: MediaRecorder;
    try {
      recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
    } catch (err) {
      const kind = classifyRecorderError(err);
      fail(kind === "recording_failed" ? "unsupported" : kind);
      return;
    }

    recorderRef.current = recorder;
    chunksRef.current = [];

    // Ignore events from a recorder that was cancelled/replaced so a stale
    // onstop can never release a newer session's microphone.
    recorder.ondataavailable = (event: BlobEvent) => {
      if (recorderRef.current !== recorder || sessionIdRef.current !== sessionId) {
        return;
      }
      if (event.data && event.data.size > 0) {
        chunksRef.current.push(event.data);
      }
    };

    recorder.onerror = () => {
      if (recorderRef.current !== recorder || sessionIdRef.current !== sessionId) {
        return;
      }
      // Discard partial audio: a later onstop must not submit it.
      cancelledRef.current = true;
      fail("recording_failed");
    };

    recorder.onstop = () => {
      if (recorderRef.current !== recorder || sessionIdRef.current !== sessionId) {
        return;
      }
      const durationMs = measureRecordingDurationMs(
        startedAtRef.current,
        monotonicNow(),
      );
      const mimeType = recorder.mimeType || preferredMime || "audio/webm";
      const blob = new Blob(chunksRef.current, { type: mimeType });
      const wasCancelled = cancelledRef.current;
      cleanupMedia();
      if (!mountedRef.current) {
        busyRef.current = false;
        return;
      }
      setElapsedSeconds(0);
      if (wasCancelled) {
        busyRef.current = false;
        setState("idle");
        return;
      }

      const audio: RecordedAudio = { blob, mimeType, durationMs };

      if (!shouldTranscribeRef.current) {
        busyRef.current = false;
        setState("idle");
        onCompleteRef.current?.(audio);
        return;
      }

      if (onCompleteRef.current) {
        onCompleteRef.current(audio);
        if (
          sessionIdRef.current !== sessionId ||
          cancelledRef.current ||
          !mountedRef.current
        ) {
          return;
        }
      }

      if (blob.size === 0) {
        busyRef.current = false;
        const emptyFailure: TranscribeFailure = {
          ok: false,
          error: "empty_transcript",
          message: RECORDER_ERROR_MESSAGES.no_speech,
        };
        setError({
          code: "no_speech",
          message: emptyFailure.message,
        });
        setState("error");
        onTranscribeErrorRef.current?.(emptyFailure);
        return;
      }

      void runTranscription(audio, sessionId);
    };

    startedAtRef.current = monotonicNow();
    try {
      recorder.start();
    } catch (err) {
      fail(classifyRecorderError(err));
      return;
    }

    setState("recording");

    tickRef.current = setInterval(() => {
      if (!mountedRef.current) return;
      const elapsedMs = measureRecordingDurationMs(
        startedAtRef.current,
        monotonicNow(),
      );
      setElapsedSeconds(
        Math.min(effectiveMaxSeconds, Math.floor(elapsedMs / 1000)),
      );
    }, 250);

    autoStopRef.current = setTimeout(() => {
      stop();
    }, effectiveMaxSeconds * 1000);
  }, [cleanupMedia, effectiveMaxSeconds, fail, runTranscription, stop]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sessionIdRef.current += 1;
      cancelledRef.current = true;
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          // Ignore during unmount.
        }
      }
      cleanup();
    };
  }, [cleanup]);

  return {
    state,
    elapsedSeconds,
    transcript,
    error,
    start,
    stop,
    cancel,
    clearError,
  };
}
