"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useState,
} from "react";
import { useTranslation } from "@/lib/i18n";
import {
  MAX_RECORDING_SECONDS,
  formatElapsedSeconds,
} from "@/lib/voice/media";
import {
  useTinyAsrVoice,
  type TinyAsrVoiceErrorKind,
} from "@/lib/voice/tinyasr";

const ERROR_VISIBLE_MS = 10000;

const ERROR_KEYS: Record<TinyAsrVoiceErrorKind, string> = {
  permission_denied: "voice.errors.permissionDenied",
  no_microphone: "voice.errors.noMicrophone",
  silent_microphone: "voice.errors.silentMicrophone",
  model_download_failed: "voice.errors.modelDownloadFailed",
  offline_model_missing: "voice.errors.offlineModelMissing",
  unsupported: "voice.errors.unsupportedOnDevice",
  no_speech: "voice.errors.didntCatch",
  worker_error: "voice.errors.workerError",
};

export interface TinyAsrVoiceButtonHandle {
  toggle: () => void;
  cancel: () => void;
}

export interface TinyAsrVoiceButtonProps {
  /** Receives finalized recognized text to populate/feed Meri's command pipeline. */
  onTranscript: (text: string) => void;
  /** Called on actionable error so caller can focus the text input. */
  onError?: () => void;
  /** Notifies parent (e.g. hero VoiceOrb) when voice capture/loading is active. */
  onActiveChange?: (active: boolean) => void;
  disabled?: boolean;
  /** Optional one-time notice when replacing Voxide after a failure. */
  notice?: string | null;
}

function formatMb(bytes: number): string {
  return (bytes / 1_000_000).toFixed(1);
}

/**
 * On-device TinyASR WebAssembly push-to-talk mic control.
 * Downloads & caches language models locally in the browser; zero audio ever
 * leaves the device. Supports English ("en") and Amharic ("am").
 */
export const TinyAsrVoiceButton = forwardRef<
  TinyAsrVoiceButtonHandle,
  TinyAsrVoiceButtonProps
>(function TinyAsrVoiceButton(
  { onTranscript, onError, onActiveChange, disabled = false, notice = null },
  ref,
) {
  const { locale, t } = useTranslation();
  const [showNotice, setShowNotice] = useState(Boolean(notice));

  const handleVoiceError = useCallback(() => {
    onError?.();
  }, [onError]);

  const {
    state,
    activeLocale,
    elapsedSeconds,
    downloadProgress,
    liveCommitted,
    liveProvisional,
    errorKind,
    silentWarning,
    start,
    stop,
    cancel,
    clearError,
  } = useTinyAsrVoice({
    locale,
    maxSeconds: MAX_RECORDING_SECONDS,
    onTranscript,
    onError: handleVoiceError,
  });

  const recording = state === "recording";
  const downloading = state === "downloading";
  const loading = state === "loading";
  const requesting = state === "requesting";
  const transcribing = state === "transcribing";
  const hasError = state === "error" && Boolean(errorKind);
  const working = downloading || loading || requesting || transcribing;
  const active = recording || working;
  const buttonDisabled = transcribing || requesting || (disabled && !recording && !downloading && !loading);

  useEffect(() => {
    onActiveChange?.(active);
  }, [active, onActiveChange]);

  useEffect(() => {
    if (!hasError) return;
    const timer = setTimeout(() => {
      clearError();
    }, ERROR_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [hasError, clearError]);

  useEffect(() => {
    if (!showNotice) return;
    const timer = setTimeout(() => setShowNotice(false), ERROR_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [showNotice]);

  const handleToggle = useCallback(() => {
    if (recording) {
      void stop();
      return;
    }
    if (downloading || loading) {
      cancel();
      return;
    }
    if (buttonDisabled) {
      return;
    }
    clearError();
    setShowNotice(false);
    void start();
  }, [
    buttonDisabled,
    cancel,
    clearError,
    downloading,
    loading,
    recording,
    start,
    stop,
  ]);

  useImperativeHandle(
    ref,
    () => ({
      toggle: handleToggle,
      cancel,
    }),
    [handleToggle, cancel],
  );

  const languageName =
    activeLocale === "am" ? t("voice.languageAm") : t("voice.languageEn");
  const languageShort = activeLocale === "am" ? "አማ" : "EN";

  const label = recording
    ? t("voice.stopRecording")
    : downloading
      ? t("voice.cancelDownload")
      : loading
        ? t("voice.preparingModel")
        : transcribing
          ? t("voice.finalizingTranscript")
          : requesting
            ? t("voice.requestingMic")
            : t("voice.startOnDevice", { language: languageName });

  const downloadPercent = downloadProgress?.percent ?? 0;
  const hasDownloadBytes =
    downloadProgress !== null && downloadProgress.totalBytes > 0;

  const errorMessage = errorKind
    ? t(ERROR_KEYS[errorKind], { language: languageName })
    : null;

  const showStatusPanel =
    downloading ||
    loading ||
    requesting ||
    recording ||
    transcribing ||
    Boolean(errorMessage) ||
    (showNotice && Boolean(notice));

  const isErrorTone = Boolean(errorMessage);

  return (
    <>
      <button
        type="button"
        onClick={handleToggle}
        disabled={buttonDisabled}
        aria-label={label}
        aria-pressed={recording}
        title={label}
        data-voice-provider="tinyasr"
        data-voice-state={state}
        data-voice-locale={activeLocale}
        className={`relative inline-flex size-10 shrink-0 items-center justify-center rounded-full border transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent active:scale-95 disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer ${
          recording
            ? "border-red-500 bg-red-500/15 text-red-500 shadow-[0_0_12px_rgba(239,68,68,0.3)]"
            : downloading || loading
              ? "border-accent bg-accent/10 text-accent"
              : hasError
                ? "border-red-500/50 text-red-500 hover:bg-red-500/10"
                : "border-border text-muted hover:border-accent/60 hover:text-accent"
        }`}
      >
        {recording ? (
          <span className="block size-3 rounded-sm bg-current" aria-hidden="true" />
        ) : downloading && hasDownloadBytes ? (
          <span className="text-[10px] font-semibold tabular-nums leading-none">
            {downloadPercent}%
          </span>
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

      {showStatusPanel ? (
        <div
          role={isErrorTone ? "alert" : "status"}
          aria-live={isErrorTone ? "assertive" : "polite"}
          data-voice-status-panel={state}
          className={`pointer-events-auto absolute bottom-full right-0 z-30 mb-2.5 w-[min(22rem,calc(100vw-2rem))] rounded-2xl border p-3 text-xs font-inter shadow-lg backdrop-blur-md ${
            isErrorTone
              ? "border-red-500/40 bg-surface text-red-500"
              : recording
                ? "border-red-500/40 bg-surface text-foreground"
                : "border-border bg-surface text-foreground"
          }`}
        >
          {downloading ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">
                  {hasDownloadBytes
                    ? t("voice.downloadingModel", {
                        language: languageName,
                        loaded: formatMb(downloadProgress.loadedBytes),
                        total: formatMb(downloadProgress.totalBytes),
                        percent: String(downloadPercent),
                      })
                    : t("voice.downloadingModelShort", {
                        language: languageName,
                      })}
                </span>
                <button
                  type="button"
                  onClick={cancel}
                  className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted hover:border-accent/60 hover:text-foreground cursor-pointer"
                >
                  {t("common.cancel")}
                </button>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-strong">
                <div
                  className="h-full rounded-full bg-accent transition-all duration-150"
                  style={{ width: `${Math.max(4, downloadPercent)}%` }}
                />
              </div>
              <p className="text-[11px] text-muted">{t("voice.onDeviceBadge")}</p>
            </div>
          ) : loading ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted">{t("voice.preparingModel")}</span>
              <button
                type="button"
                onClick={cancel}
                className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted hover:border-accent/60 hover:text-foreground cursor-pointer"
              >
                {t("common.cancel")}
              </button>
            </div>
          ) : requesting ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted">{t("voice.requestingMic")}</span>
              <button
                type="button"
                onClick={cancel}
                className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted hover:border-accent/60 hover:text-foreground cursor-pointer"
              >
                {t("common.cancel")}
              </button>
            </div>
          ) : recording ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="inline-block size-2 shrink-0 rounded-full bg-red-500 animate-pulse"
                    aria-hidden="true"
                  />
                  <span className="font-medium tabular-nums truncate">
                    {t("voice.recordingStatus", {
                      elapsed: formatElapsedSeconds(elapsedSeconds),
                      max: formatElapsedSeconds(MAX_RECORDING_SECONDS),
                    })}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="rounded-full border border-border bg-surface-strong px-1.5 py-0.5 text-[10px] font-semibold uppercase text-muted">
                    {languageShort}
                  </span>
                  <button
                    type="button"
                    onClick={cancel}
                    aria-label={t("voice.cancelRecording")}
                    className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted hover:border-red-500/50 hover:text-red-500 cursor-pointer"
                  >
                    {t("common.cancel")}
                  </button>
                </div>
              </div>

              {liveCommitted || liveProvisional ? (
                <p
                  data-voice-live-transcript="true"
                  className="max-h-24 overflow-y-auto rounded-xl bg-surface-strong/70 px-2.5 py-1.5 text-sm leading-snug text-foreground"
                >
                  {liveCommitted}
                  {liveCommitted && liveProvisional ? " " : ""}
                  {liveProvisional ? (
                    <span className="text-muted italic">{liveProvisional}</span>
                  ) : null}
                </p>
              ) : (
                <p className="text-[11px] text-muted">
                  {silentWarning
                    ? t("voice.silentWarning")
                    : t("voice.liveListening")}
                </p>
              )}
            </div>
          ) : transcribing ? (
            <span className="text-muted">{t("voice.finalizingTranscript")}</span>
          ) : errorMessage ? (
            <div className="flex items-start justify-between gap-2">
              <span>{errorMessage}</span>
              <button
                type="button"
                onClick={clearError}
                aria-label={t("common.close")}
                className="shrink-0 rounded-full px-1.5 py-0.5 text-xs text-muted hover:text-foreground cursor-pointer"
              >
                ×
              </button>
            </div>
          ) : notice ? (
            <span className="text-muted">{notice}</span>
          ) : null}
        </div>
      ) : null}
    </>
  );
});
