"use client";

import { useCallback, useEffect, useState } from "react";
import { resolveBusyDisplayMessage } from "@/lib/assistant/busy";
import { useTranslation } from "@/lib/i18n";
import {
  MAX_RECORDING_SECONDS,
  formatElapsedSeconds,
  type RecorderFailureKind,
} from "@/lib/voice/media";
import type { TranscribeErrorCode, TranscribeFailure } from "@/lib/voice/transcribe";
import { useVoiceRecorder } from "@/lib/voice/use-voice-recorder";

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
  provider_busy: "voice.errors.providerBusy",
  transcription_unavailable: "voice.errors.unavailable",
  timeout: "voice.errors.timeout",
  network: "voice.errors.network",
  config: "voice.errors.failed",
  unknown: "voice.errors.failed",
};

export interface FallbackVoiceButtonProps {
  /** Receives the trimmed, non-empty transcript; route it through the normal text submit path. */
  onTranscript: (text: string) => void;
  /** Called after any failure so the caller can focus the text input. */
  onError?: () => void;
  disabled?: boolean;
  /** Optional note added to the tooltip and shown once on mount. */
  notice?: string | null;
}

/**
 * Push-to-talk mic (tap to start, tap to stop) that records with
 * MediaRecorder and transcribes through the AI engine `/transcribe` endpoint
 * via `useVoiceRecorder`. Used only when Voxide is unavailable.
 */
export function FallbackVoiceButton({
  onTranscript,
  onError,
  disabled = false,
  notice = null,
}: FallbackVoiceButtonProps) {
  const { t } = useTranslation();
  const [errorState, setErrorState] = useState<{
    key: string;
    customText?: string;
    id: number;
  } | null>(null);
  // Shown once when this mic replaces Voxide after a failure.
  const [showNotice, setShowNotice] = useState(Boolean(notice));

  const showError = useCallback(
    (key: string, customText?: string) => {
      setErrorState((prev) => ({
        key,
        customText,
        id: (prev?.id ?? 0) + 1,
      }));
      onError?.();
    },
    [onError],
  );

  const handleTranscript = useCallback(
    (rawText: string) => {
      const trimmed = rawText.trim();
      if (!trimmed) {
        showError("voice.errors.didntCatch");
        return;
      }
      onTranscript(trimmed);
    },
    [onTranscript, showError],
  );

  const handleRecorderError = useCallback(
    (kind: RecorderFailureKind) => {
      showError(RECORDER_ERROR_KEYS[kind]);
    },
    [showError],
  );

  const handleTranscribeError = useCallback(
    (failure: TranscribeFailure) => {
      const key = TRANSCRIBE_ERROR_KEYS[failure.error] ?? "voice.errors.failed";
      const customText =
        failure.error === "provider_busy" ? failure.message : undefined;
      showError(key, customText);
    },
    [showError],
  );

  const {
    state,
    elapsedSeconds,
    start,
    stop,
    clearError: clearRecorderError,
  } = useVoiceRecorder({
    maxSeconds: MAX_RECORDING_SECONDS,
    autoTranscribe: true,
    onTranscript: handleTranscript,
    onError: handleRecorderError,
    onTranscribeError: handleTranscribeError,
  });

  useEffect(() => {
    if (!errorState) return;
    const timer = setTimeout(() => {
      setErrorState(null);
      clearRecorderError();
    }, ERROR_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [errorState, clearRecorderError]);

  useEffect(() => {
    if (!showNotice) return;
    const timer = setTimeout(() => setShowNotice(false), ERROR_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [showNotice]);

  const recording = state === "recording";
  const requesting = state === "requesting";
  const transcribing = state === "transcribing";
  const errorKey = errorState?.key ?? null;
  const hasError = Boolean(errorKey) || state === "error";
  const working = requesting || transcribing;
  const buttonDisabled = transcribing || requesting || (disabled && !recording);

  const uiState = recording
    ? "recording"
    : requesting
      ? "requesting"
      : transcribing
        ? "transcribing"
        : hasError
          ? "error"
          : "idle";

  const handleClick = () => {
    if (recording) {
      stop();
      return;
    }
    if (buttonDisabled) return;
    setErrorState(null);
    clearRecorderError();
    setShowNotice(false);
    void start();
  };

  const label = recording
    ? t("voice.stopRecording")
    : transcribing
      ? t("voice.transcribing")
      : requesting
        ? t("voice.requestingMic")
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
    statusText = errorState?.customText
      ? resolveBusyDisplayMessage(errorState.customText, t(errorKey))
      : t(errorKey);
    statusTone = "error";
  } else if (state === "error") {
    statusText = t("voice.errors.failed");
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
        data-voice-state={uiState}
        className={`inline-flex size-10 shrink-0 items-center justify-center rounded-full border transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent active:scale-95 disabled:cursor-not-allowed disabled:opacity-60 ${
          recording
            ? "border-red-500 bg-red-500/10 text-red-500"
            : hasError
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
