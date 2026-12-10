"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import {
  MAX_RECORDING_SECONDS,
  formatElapsedSeconds,
  type RecorderFailureKind,
} from "@/lib/voice/media";
import { transcribeAudio, type TranscribeErrorCode } from "@/lib/voice/transcribe";
import { useVoiceRecorder, type RecordedAudio } from "@/lib/voice/use-voice-recorder";

const ERROR_VISIBLE_MS = 8000;

const RECORDER_ERROR_KEYS: Record<RecorderFailureKind, string> = {
  permission_denied: "voice.errors.permissionDenied",
  no_microphone: "voice.errors.noMicrophone",
  unsupported: "voice.errors.unsupported",
  recording_failed: "voice.errors.recordingFailed",
};

const TRANSCRIBE_ERROR_KEYS: Record<TranscribeErrorCode, string> = {
  empty_transcript: "voice.errors.didntCatch",
  invalid_audio: "voice.errors.invalidAudio",
  audio_too_large: "voice.errors.tooLarge",
  transcription_unavailable: "voice.errors.unavailable",
  timeout: "voice.errors.timeout",
  network: "voice.errors.network",
  config: "voice.errors.failed",
  unknown: "voice.errors.failed",
};

export interface FallbackVoiceButtonProps {
  /** Receives the transcript; route it through the normal text submit path. */
  onTranscript: (text: string) => void;
  /** Called after any failure so the caller can focus the text input. */
  onError?: () => void;
  disabled?: boolean;
  /** Optional note added to the tooltip and shown once on mount. */
  notice?: string | null;
}

/**
 * Push-to-talk mic (tap to start, tap to stop) that records with
 * MediaRecorder and transcribes through the AI engine `/transcribe` endpoint.
 * Used only when Voxide is unavailable.
 */
export function FallbackVoiceButton({
  onTranscript,
  onError,
  disabled = false,
  notice = null,
}: FallbackVoiceButtonProps) {
  const { t } = useTranslation();
  const [transcribing, setTranscribing] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  // Shown once when this mic replaces Voxide after a failure.
  const [showNotice, setShowNotice] = useState(Boolean(notice));
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const clearError = useCallback(() => {
    if (errorTimerRef.current) {
      clearTimeout(errorTimerRef.current);
      errorTimerRef.current = null;
    }
    setErrorKey(null);
  }, []);

  const showError = useCallback(
    (key: string) => {
      if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
      setErrorKey(key);
      errorTimerRef.current = setTimeout(() => {
        errorTimerRef.current = null;
        setErrorKey(null);
      }, ERROR_VISIBLE_MS);
      onError?.();
    },
    [onError],
  );

  const handleComplete = useCallback(
    async ({ blob, mimeType, durationMs }: RecordedAudio) => {
      if (blob.size === 0) {
        showError("voice.errors.didntCatch");
        return;
      }

      const controller = new AbortController();
      abortRef.current = controller;
      setTranscribing(true);

      const result = await transcribeAudio(blob, {
        mimeType,
        durationMs,
        signal: controller.signal,
      });

      if (controller.signal.aborted) return;
      abortRef.current = null;
      setTranscribing(false);

      if (result.ok) {
        onTranscript(result.text);
        return;
      }

      showError(TRANSCRIBE_ERROR_KEYS[result.error] ?? "voice.errors.failed");
    },
    [onTranscript, showError],
  );

  const handleRecorderError = useCallback(
    (kind: RecorderFailureKind) => {
      showError(RECORDER_ERROR_KEYS[kind]);
    },
    [showError],
  );

  const { state, elapsedSeconds, start, stop } = useVoiceRecorder({
    maxSeconds: MAX_RECORDING_SECONDS,
    onComplete: (audio) => {
      void handleComplete(audio);
    },
    onError: handleRecorderError,
  });

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!showNotice) return;
    const timer = setTimeout(() => setShowNotice(false), ERROR_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [showNotice]);

  const recording = state === "recording";
  const requesting = state === "requesting";
  const working = requesting || transcribing;
  const buttonDisabled = transcribing || requesting || (disabled && !recording);

  const handleClick = () => {
    if (recording) {
      stop();
      return;
    }
    if (buttonDisabled) return;
    clearError();
    setShowNotice(false);
    void start();
  };

  const label = recording
    ? t("voice.stopRecording")
    : transcribing
      ? t("voice.transcribing")
      : t("voice.startRecording");

  let statusText: string | null = null;
  let statusTone: "info" | "recording" | "error" = "info";
  if (recording) {
    statusText = t("voice.recordingStatus", {
      elapsed: formatElapsedSeconds(elapsedSeconds),
      max: formatElapsedSeconds(MAX_RECORDING_SECONDS),
    });
    statusTone = "recording";
  } else if (requesting) {
    statusText = t("voice.requestingMic");
  } else if (transcribing) {
    statusText = t("voice.transcribing");
  } else if (errorKey) {
    statusText = t(errorKey);
    statusTone = "error";
  } else if (showNotice && notice) {
    statusText = notice;
  }

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        disabled={buttonDisabled}
        aria-label={label}
        aria-pressed={recording}
        title={notice ? `${label} - ${notice}` : label}
        data-voice-provider="gemini-fallback"
        className={`inline-flex size-10 shrink-0 items-center justify-center rounded-full border transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent active:scale-95 disabled:cursor-not-allowed disabled:opacity-60 ${
          recording
            ? "border-red-500 bg-red-500/10 text-red-500"
            : errorKey
              ? "border-red-500/50 text-red-500 hover:bg-red-500/10"
              : "border-border text-muted hover:border-accent/60 hover:text-accent"
        }`}
      >
        {recording ? (
          <span className="block size-3 rounded-sm bg-current" aria-hidden="true" />
        ) : working ? (
          <span
            className="block size-4 animate-spin rounded-full border-2 border-current border-t-transparent"
            aria-hidden="true"
          />
        ) : (
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            className="size-4"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15a3 3 0 003-3V6a3 3 0 00-6 0v6a3 3 0 003 3z" />
          </svg>
        )}
      </button>
      {statusText ? (
        <span
          role={statusTone === "error" ? "alert" : "status"}
          aria-live={statusTone === "error" ? "assertive" : "polite"}
          className={`pointer-events-none absolute bottom-full right-0 z-20 mb-2 w-max max-w-[16rem] rounded-xl border px-3 py-1.5 text-xs font-inter shadow-md ${
            statusTone === "error"
              ? "border-red-500/40 bg-surface text-red-500"
              : statusTone === "recording"
                ? "border-red-500/40 bg-surface text-foreground"
                : "border-border bg-surface text-muted"
          }`}
        >
          {statusText}
        </span>
      ) : null}
    </>
  );
}
