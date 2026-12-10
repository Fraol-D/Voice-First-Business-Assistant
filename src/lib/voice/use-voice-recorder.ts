"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  MAX_RECORDING_SECONDS,
  classifyRecorderError,
  pickSupportedMimeType,
  type RecorderFailureKind,
} from "@/lib/voice/media";

export type RecorderState = "idle" | "requesting" | "recording";

export interface RecordedAudio {
  blob: Blob;
  mimeType: string;
  durationMs: number;
}

export interface UseVoiceRecorderOptions {
  /** Auto-stop after this many seconds. Defaults to 30. */
  maxSeconds?: number;
  /** Called once with the finished recording after stop (manual or auto). */
  onComplete: (audio: RecordedAudio) => void;
  /** Called when the microphone or MediaRecorder cannot be used. */
  onError?: (kind: RecorderFailureKind) => void;
}

export interface UseVoiceRecorder {
  state: RecorderState;
  elapsedSeconds: number;
  start: () => Promise<void>;
  stop: () => void;
  cancel: () => void;
}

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
  onError,
}: UseVoiceRecorderOptions): UseVoiceRecorder {
  const [state, setState] = useState<RecorderState>("idle");
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef(0);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const autoStopRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelledRef = useRef(false);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const onCompleteRef = useRef(onComplete);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    onCompleteRef.current = onComplete;
    onErrorRef.current = onError;
  }, [onComplete, onError]);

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

  const cleanup = useCallback(() => {
    clearTimers();
    releaseStream(streamRef.current);
    streamRef.current = null;
    recorderRef.current = null;
    chunksRef.current = [];
    busyRef.current = false;
  }, [clearTimers]);

  const fail = useCallback(
    (kind: RecorderFailureKind) => {
      cleanup();
      if (!mountedRef.current) return;
      setState("idle");
      setElapsedSeconds(0);
      onErrorRef.current?.(kind);
    },
    [cleanup],
  );

  const stop = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder) return;
    clearTimers();
    if (recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        fail("recording_failed");
      }
    }
  }, [clearTimers, fail]);

  const cancel = useCallback(() => {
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
      setState("idle");
      setElapsedSeconds(0);
    }
  }, [cleanup]);

  const start = useCallback(async () => {
    if (busyRef.current) return;

    if (!isRecordingSupported()) {
      onErrorRef.current?.("unsupported");
      return;
    }

    busyRef.current = true;
    cancelledRef.current = false;
    setState("requesting");
    setElapsedSeconds(0);

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      fail(classifyRecorderError(error));
      return;
    }

    if (cancelledRef.current || !mountedRef.current) {
      releaseStream(stream);
      busyRef.current = false;
      return;
    }

    streamRef.current = stream;
    const preferredMime = pickSupportedMimeType();

    let recorder: MediaRecorder;
    try {
      recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
    } catch (error) {
      const kind = classifyRecorderError(error);
      fail(kind === "recording_failed" ? "unsupported" : kind);
      return;
    }

    recorderRef.current = recorder;
    chunksRef.current = [];

    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) {
        chunksRef.current.push(event.data);
      }
    };

    recorder.onerror = () => {
      // Discard partial audio: a later onstop must not submit it.
      cancelledRef.current = true;
      fail("recording_failed");
    };

    recorder.onstop = () => {
      const durationMs = Math.max(0, Date.now() - startedAtRef.current);
      const mimeType = recorder.mimeType || preferredMime || "audio/webm";
      const blob = new Blob(chunksRef.current, { type: mimeType });
      const wasCancelled = cancelledRef.current;
      cleanup();
      if (!mountedRef.current) return;
      setState("idle");
      setElapsedSeconds(0);
      if (!wasCancelled) {
        onCompleteRef.current({ blob, mimeType, durationMs });
      }
    };

    try {
      recorder.start();
    } catch (error) {
      fail(classifyRecorderError(error));
      return;
    }

    startedAtRef.current = Date.now();
    setState("recording");

    tickRef.current = setInterval(() => {
      setElapsedSeconds(
        Math.min(maxSeconds, Math.floor((Date.now() - startedAtRef.current) / 1000)),
      );
    }, 250);

    autoStopRef.current = setTimeout(() => {
      stop();
    }, maxSeconds * 1000);
  }, [cleanup, fail, maxSeconds, stop]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelledRef.current = true;
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          // Ignore during unmount.
        }
      }
      clearTimers();
      releaseStream(streamRef.current);
      streamRef.current = null;
      recorderRef.current = null;
    };
  }, [clearTimers]);

  return { state, elapsedSeconds, start, stop, cancel };
}
