"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useVoxideVoice } from "@voxide/react";
import { FallbackVoiceButton } from "@/components/voice/fallback-voice-button";
import {
  TinyAsrVoiceButton,
  type TinyAsrVoiceButtonHandle,
} from "@/components/voice/tinyasr-voice-button";
import {
  getAiEngineUrl,
  TINYASR_ENABLED,
  VOXIDE_ENABLED,
} from "@/lib/config";
import { useTranslation } from "@/lib/i18n";
import { resolveVoiceMode, type VoxideInitState } from "@/lib/voice/fallback";
import { isTinyAsrSupported } from "@/lib/voice/tinyasr";
import { ai } from "@/lib/voxide/client";

const ACTIVE_STATUSES = new Set([
  "connecting",
  "listening",
  "thinking",
  "speaking",
  "executing",
]);

const HAS_VOXIDE_KEY = Boolean(process.env.NEXT_PUBLIC_VOXIDE_PUBLIC_KEY?.trim());
const HAS_AI_ENGINE_URL = Boolean(getAiEngineUrl());

const emptySubscribe = () => () => {};
function useTinyAsrBrowserSupport(): boolean {
  return useSyncExternalStore(
    emptySubscribe,
    () => isTinyAsrSupported(),
    () => false,
  );
}

export interface AssistantVoiceControlHandle {
  toggle: () => void;
}

export interface AssistantVoiceControlProps {
  /**
   * Receives text transcribed by voice when immediate submission is requested
   * (used by Gemini fallback, or by TinyASR if `onTranscriptDraft` is not set).
   */
  onTranscript?: (text: string) => void;
  /**
   * Receives finalized TinyASR transcript to place in the composer (`#chat-input`)
   * for quick user review/edit before submitting into Meri's text pipeline.
   */
  onTranscriptDraft?: (text: string) => void;
  /** Called when voice fails, so the caller can focus the text input. */
  onFallbackError?: () => void;
  /** Reports whether the active voice provider is currently recording/active (syncs VoiceOrb). */
  onListeningChange?: (active: boolean) => void;
  /** Disables starting a new voice recording (e.g. while a turn is busy). */
  disabled?: boolean;
}

/**
 * Mic control for the assistant composer.
 *
 * Provider resolution order:
 * 1. Voxide (when explicitly enabled, keyed, and healthy)
 * 2. On-device TinyASR WebAssembly (default when Voxide is off/unavailable; 100% local, works offline)
 * 3. Gemini server fallback (`NEXT_PUBLIC_AI_ENGINE_URL/transcribe`) on unsupported browsers
 */
export const AssistantVoiceControl = forwardRef<
  AssistantVoiceControlHandle,
  AssistantVoiceControlProps
>(function AssistantVoiceControl(
  {
    onTranscript,
    onTranscriptDraft,
    onFallbackError,
    onListeningChange,
    disabled = false,
  } = {},
  ref,
) {
  const { t } = useTranslation();
  const { status, connect, disconnect, errorCode } = useVoxideVoice(ai);
  const [initState, setInitState] = useState<VoxideInitState>("idle");
  const [erroredInSession, setErroredInSession] = useState(false);
  const tinyAsrSupported = useTinyAsrBrowserSupport();
  const tinyAsrRef = useRef<TinyAsrVoiceButtonHandle | null>(null);

  // Mid-session errors are sticky: once Voxide errors (via status or errorCode),
  // stay on TinyASR / fallback for the rest of this page session instead of flapping.
  const hasLiveError = status === "error" || Boolean(errorCode);
  if (!erroredInSession && hasLiveError) {
    setErroredInSession(true);
  }

  useEffect(() => {
    if (!ai) return;
    const client = ai;
    const check = () => {
      if (client.getSnapshot().status === "error") {
        setErroredInSession(true);
      }
    };
    return client.subscribe(check);
  }, []);

  const handleFallbackTranscript = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      onTranscript?.(trimmed);
    },
    [onTranscript],
  );

  const handleTinyAsrTranscript = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      if (onTranscriptDraft) {
        onTranscriptDraft(trimmed);
      } else {
        onTranscript?.(trimmed);
      }
    },
    [onTranscript, onTranscriptDraft],
  );

  const decision = resolveVoiceMode({
    voxideEnabled: VOXIDE_ENABLED,
    hasVoxideKey: HAS_VOXIDE_KEY && ai !== null,
    voxideInitState: initState,
    voxideStatus: status,
    voxideErrorCode: errorCode ?? null,
    voxideErroredInSession: erroredInSession || hasLiveError,
    tinyAsrEnabled: TINYASR_ENABLED,
    tinyAsrSupported,
    hasAiEngineUrl: HAS_AI_ENGINE_URL,
  });

  const voxideActive = decision.mode === "voxide" && ACTIVE_STATUSES.has(status);

  useEffect(() => {
    if (decision.mode === "voxide") {
      onListeningChange?.(voxideActive);
    } else if (decision.mode === "unavailable") {
      onListeningChange?.(false);
    }
  }, [decision.mode, voxideActive, onListeningChange]);

  const handleVoxideToggle = useCallback(() => {
    if (voxideActive) {
      disconnect();
      return;
    }

    if (initState === "initializing") return;

    setInitState("initializing");
    Promise.resolve()
      .then(() => connect())
      .then(() => {
        setInitState((prev) => (prev === "failed" ? prev : "ready"));
      })
      .catch(() => {
        // 403 / out of credits / network: hand over to TinyASR / fallback.
        setInitState("failed");
        setErroredInSession(true);
      });
  }, [connect, disconnect, initState, voxideActive]);

  useImperativeHandle(
    ref,
    () => ({
      toggle: () => {
        if (decision.mode === "tinyasr") {
          tinyAsrRef.current?.toggle();
        } else if (decision.mode === "voxide") {
          handleVoxideToggle();
        } else {
          onFallbackError?.();
        }
      },
    }),
    [decision.mode, handleVoxideToggle, onFallbackError],
  );

  if (decision.mode === "unavailable") return null;

  if (decision.mode === "tinyasr") {
    const notice =
      decision.reason === "voxide_disabled" ||
      decision.reason === "voxide_missing_key"
        ? null
        : t("voice.fallbackNotice");

    return (
      <TinyAsrVoiceButton
        ref={tinyAsrRef}
        onTranscript={handleTinyAsrTranscript}
        onError={onFallbackError}
        onActiveChange={onListeningChange}
        disabled={disabled || (!onTranscript && !onTranscriptDraft)}
        notice={notice}
      />
    );
  }

  if (decision.mode === "gemini_fallback") {
    const notice =
      decision.reason === "voxide_disabled" || decision.reason === "voxide_missing_key"
        ? null
        : t("voice.fallbackNotice");

    return (
      <FallbackVoiceButton
        onTranscript={handleFallbackTranscript}
        onError={onFallbackError}
        disabled={disabled || !onTranscript}
        notice={notice}
      />
    );
  }

  const label = voxideActive ? t("voice.stopVoice") : t("voice.startVoice");

  return (
    <button
      type="button"
      onClick={handleVoxideToggle}
      aria-label={label}
      title={label}
      data-voice-provider="voxide"
      className={`inline-flex size-10 shrink-0 items-center justify-center rounded-full border transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent active:scale-95 ${
        voxideActive
          ? "border-accent bg-accent/10 text-accent"
          : "border-border text-muted hover:border-accent/60 hover:text-accent"
      }`}
    >
      {voxideActive ? (
        <span className="flex h-4 items-center gap-0.5" aria-hidden="true">
          <span className="h-2 w-0.5 rounded-full bg-current animate-pulse" />
          <span className="h-4 w-0.5 rounded-full bg-current animate-pulse [animation-delay:75ms]" />
          <span className="h-3 w-0.5 rounded-full bg-current animate-pulse [animation-delay:150ms]" />
        </span>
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
  );
});
