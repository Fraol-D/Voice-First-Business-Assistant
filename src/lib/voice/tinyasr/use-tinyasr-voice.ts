"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  MAX_RECORDING_SECONDS,
  classifyRecorderError,
  monotonicNow,
} from "@/lib/voice/media";
import {
  SILENT_MIC_THRESHOLD,
  startMicrophoneCapture,
  type MicrophoneCaptureHandle,
} from "./audio";
import { TinyAsrCacheError, type DownloadProgress } from "./cache";
import { getTinyAsrClient } from "./client";
import {
  isTinyAsrSupported,
  normalizeTinyAsrLocale,
  type TinyAsrLocale,
} from "./models";

export type TinyAsrVoiceState =
  | "idle"
  | "downloading"
  | "loading"
  | "requesting"
  | "recording"
  | "transcribing"
  | "error";

export type TinyAsrVoiceErrorKind =
  | "permission_denied"
  | "no_microphone"
  | "silent_microphone"
  | "model_download_failed"
  | "offline_model_missing"
  | "unsupported"
  | "no_speech"
  | "worker_error";

export interface UseTinyAsrVoiceOptions {
  /** Active UI locale ("en" or "am"). */
  locale: string;
  /** Maximum recording length in seconds (default: 30). */
  maxSeconds?: number;
  /** Called with the finalized trimmed transcript after stop & flush. */
  onTranscript?: (text: string) => void;
  /** Called whenever a user-actionable voice error occurs. */
  onError?: (kind: TinyAsrVoiceErrorKind) => void;
}

export interface UseTinyAsrVoiceReturn {
  state: TinyAsrVoiceState;
  activeLocale: TinyAsrLocale;
  elapsedSeconds: number;
  downloadProgress: DownloadProgress | null;
  liveCommitted: string;
  liveProvisional: string;
  liveTranscript: string;
  errorKind: TinyAsrVoiceErrorKind | null;
  silentWarning: boolean;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  cancel: () => void;
  clearError: () => void;
}

function classifyStartError(error: unknown): TinyAsrVoiceErrorKind {
  if (error instanceof TinyAsrCacheError) {
    if (error.kind === "offline_model_missing") return "offline_model_missing";
    if (error.kind === "unsupported_decompression") return "unsupported";
    return "model_download_failed";
  }

  const recorderKind = classifyRecorderError(error);
  if (recorderKind === "permission_denied") return "permission_denied";
  if (recorderKind === "no_microphone") return "no_microphone";
  if (recorderKind === "unsupported") return "unsupported";

  return "worker_error";
}

export function useTinyAsrVoice(
  options: UseTinyAsrVoiceOptions,
): UseTinyAsrVoiceReturn {
  const activeLocale = normalizeTinyAsrLocale(options.locale);
  const maxSeconds = options.maxSeconds ?? MAX_RECORDING_SECONDS;

  const [state, setState] = useState<TinyAsrVoiceState>("idle");
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgress | null>(null);
  const [liveCommitted, setLiveCommitted] = useState("");
  const [liveProvisional, setLiveProvisional] = useState("");
  const [liveTranscript, setLiveTranscript] = useState("");
  const [errorKind, setErrorKind] = useState<TinyAsrVoiceErrorKind | null>(null);
  const [silentWarning, setSilentWarning] = useState(false);

  const stateRef = useRef<TinyAsrVoiceState>("idle");
  const localeRef = useRef<TinyAsrLocale>(activeLocale);
  const sessionTokenRef = useRef(0);
  const acceptingAudioRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const captureRef = useRef<MicrophoneCaptureHandle | null>(null);
  const tickIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const maxTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startedAtRef = useRef<number | null>(null);

  const onTranscriptRef = useRef(options.onTranscript);
  const onErrorRef = useRef(options.onError);

  useEffect(() => {
    onTranscriptRef.current = options.onTranscript;
    onErrorRef.current = options.onError;
  }, [options.onTranscript, options.onError]);

  const setVoiceState = useCallback((next: TinyAsrVoiceState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const clearTimers = useCallback(() => {
    if (tickIntervalRef.current !== null) {
      clearInterval(tickIntervalRef.current);
      tickIntervalRef.current = null;
    }
    if (maxTimeoutRef.current !== null) {
      clearTimeout(maxTimeoutRef.current);
      maxTimeoutRef.current = null;
    }
    startedAtRef.current = null;
  }, []);

  const resetLiveTranscript = useCallback(() => {
    setLiveCommitted("");
    setLiveProvisional("");
    setLiveTranscript("");
    setSilentWarning(false);
  }, []);

  const reportError = useCallback(
    (kind: TinyAsrVoiceErrorKind) => {
      clearTimers();
      setDownloadProgress(null);
      setErrorKind(kind);
      setVoiceState("error");
      onErrorRef.current?.(kind);
    },
    [clearTimers, setVoiceState],
  );

  const cancel = useCallback(() => {
    sessionTokenRef.current += 1;
    acceptingAudioRef.current = false;
    clearTimers();

    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }

    if (captureRef.current) {
      captureRef.current.cancel();
      captureRef.current = null;
    }

    void getTinyAsrClient().cancelSession();

    setDownloadProgress(null);
    setElapsedSeconds(0);
    resetLiveTranscript();
    setErrorKind(null);
    setVoiceState("idle");
  }, [clearTimers, resetLiveTranscript, setVoiceState]);

  const stop = useCallback(async () => {
    if (stateRef.current !== "recording") {
      return;
    }

    const token = sessionTokenRef.current;
    clearTimers();
    setVoiceState("transcribing");

    const capture = captureRef.current;
    captureRef.current = null;

    let stats = {
      totalSamples: 0,
      peakAmplitude: 0,
      usedFallbackProcessor: false,
      reopenedWithBrowserProcessing: false,
    };

    try {
      if (capture) {
        stats = await capture.stopAndFlush();
      }
      acceptingAudioRef.current = false;

      if (token !== sessionTokenRef.current) {
        return;
      }

      const client = getTinyAsrClient();
      const finalState = await client.finishSession();

      if (token !== sessionTokenRef.current) {
        return;
      }

      const finalText = finalState.fullText.trim();
      setElapsedSeconds(0);
      resetLiveTranscript();

      if (!finalText) {
        if (stats.totalSamples === 0 || stats.peakAmplitude < SILENT_MIC_THRESHOLD) {
          reportError("silent_microphone");
        } else {
          reportError("no_speech");
        }
        return;
      }

      setErrorKind(null);
      setVoiceState("idle");
      onTranscriptRef.current?.(finalText);
    } catch {
      acceptingAudioRef.current = false;
      if (token !== sessionTokenRef.current) {
        return;
      }
      getTinyAsrClient().resetWorker();
      reportError("worker_error");
    }
  }, [clearTimers, reportError, resetLiveTranscript, setVoiceState]);

  const start = useCallback(async () => {
    if (
      stateRef.current === "downloading" ||
      stateRef.current === "loading" ||
      stateRef.current === "requesting" ||
      stateRef.current === "recording" ||
      stateRef.current === "transcribing"
    ) {
      return;
    }

    if (!isTinyAsrSupported()) {
      reportError("unsupported");
      return;
    }

    const token = ++sessionTokenRef.current;
    const targetLocale = localeRef.current;

    setErrorKind(null);
    setElapsedSeconds(0);
    resetLiveTranscript();

    const abortController = new AbortController();
    abortRef.current = abortController;

    const client = getTinyAsrClient();

    try {
      if (!client.isModelLoadedInWorker(targetLocale)) {
        setDownloadProgress({ loadedBytes: 0, totalBytes: 0, percent: 0 });
        setVoiceState("downloading");

        await client.ensureReady(targetLocale, {
          signal: abortController.signal,
          onProgress: (progress) => {
            if (token !== sessionTokenRef.current) return;
            if (progress.phase === "loading") {
              setDownloadProgress(null);
              setVoiceState("loading");
            } else {
              setDownloadProgress({
                loadedBytes: progress.loadedBytes,
                totalBytes: progress.totalBytes,
                percent: progress.percent,
              });
              setVoiceState("downloading");
            }
          },
        });
      }

      if (token !== sessionTokenRef.current) {
        return;
      }

      abortRef.current = null;
      setDownloadProgress(null);
      setVoiceState("requesting");

      // Buffer any early PCM chunks emitted right after getUserMedia resolves
      // until tinyasr_session_new completes so no leading speech is lost.
      let sessionStarted = false;
      const preSessionQueue: Float32Array[] = [];
      acceptingAudioRef.current = true;

      const capture = await startMicrophoneCapture({
        onChunk: (pcm16k) => {
          if (token !== sessionTokenRef.current || !acceptingAudioRef.current) {
            return;
          }
          if (!sessionStarted) {
            preSessionQueue.push(pcm16k);
            return;
          }
          client.pushAudio(pcm16k);
        },
        onSilentMicrophone: () => {
          if (token === sessionTokenRef.current && stateRef.current === "recording") {
            setSilentWarning(true);
          }
        },
        onCaptureError: () => {
          if (token === sessionTokenRef.current && stateRef.current === "recording") {
            acceptingAudioRef.current = false;
            captureRef.current?.cancel();
            captureRef.current = null;
            void client.cancelSession();
            reportError("no_microphone");
          }
        },
      });

      if (token !== sessionTokenRef.current) {
        acceptingAudioRef.current = false;
        capture.cancel();
        return;
      }

      captureRef.current = capture;

      await client.startSession(targetLocale, (transcript) => {
        if (token !== sessionTokenRef.current) return;
        setLiveCommitted(transcript.committedText);
        setLiveProvisional(transcript.provisionalText);
        setLiveTranscript(transcript.fullText);
      });

      if (token !== sessionTokenRef.current) {
        acceptingAudioRef.current = false;
        capture.cancel();
        captureRef.current = null;
        void client.cancelSession();
        return;
      }

      sessionStarted = true;
      for (const queued of preSessionQueue) {
        client.pushAudio(queued);
      }
      preSessionQueue.length = 0;

      startedAtRef.current = monotonicNow();
      setElapsedSeconds(0);
      setVoiceState("recording");

      tickIntervalRef.current = setInterval(() => {
        if (startedAtRef.current === null) return;
        const secs = Math.min(
          maxSeconds,
          Math.floor((monotonicNow() - startedAtRef.current) / 1000),
        );
        setElapsedSeconds(secs);
      }, 250);

      maxTimeoutRef.current = setTimeout(() => {
        void stop();
      }, maxSeconds * 1000);
    } catch (error) {
      abortRef.current = null;
      acceptingAudioRef.current = false;
      if (token !== sessionTokenRef.current) {
        return;
      }
      if (error instanceof TinyAsrCacheError && error.kind === "aborted") {
        setDownloadProgress(null);
        setVoiceState("idle");
        return;
      }

      if (captureRef.current) {
        captureRef.current.cancel();
        captureRef.current = null;
      }

      const kind = classifyStartError(error);
      if (kind === "worker_error") {
        client.resetWorker();
      }
      reportError(kind);
    }
  }, [maxSeconds, reportError, resetLiveTranscript, setVoiceState, stop]);

  const clearError = useCallback(() => {
    setErrorKind(null);
    if (stateRef.current === "error") {
      setVoiceState("idle");
    }
  }, [setVoiceState]);

  // Keep locale ref synchronized; if user switches language mid-session, cleanly cancel
  useEffect(() => {
    const previousLocale = localeRef.current;
    localeRef.current = activeLocale;
    if (previousLocale !== activeLocale && stateRef.current !== "idle" && stateRef.current !== "error") {
      cancel();
    }
  }, [activeLocale, cancel]);

  // Clean teardown on unmount
  useEffect(() => {
    return () => {
      sessionTokenRef.current += 1;
      clearTimers();
      abortRef.current?.abort();
      abortRef.current = null;
      captureRef.current?.cancel();
      captureRef.current = null;
      void getTinyAsrClient().cancelSession();
    };
  }, [clearTimers]);

  return {
    state,
    activeLocale,
    elapsedSeconds,
    downloadProgress,
    liveCommitted,
    liveProvisional,
    liveTranscript,
    errorKind,
    silentWarning,
    start,
    stop,
    cancel,
    clearError,
  };
}
