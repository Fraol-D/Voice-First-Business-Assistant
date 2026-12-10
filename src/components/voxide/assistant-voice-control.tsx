"use client";

import { useCallback, useEffect, useState } from "react";
import { useVoxideVoice } from "@voxide/react";
import { FallbackVoiceButton } from "@/components/voice/fallback-voice-button";
import { getAiEngineUrl, VOXIDE_ENABLED } from "@/lib/config";
import { useTranslation } from "@/lib/i18n";
import { resolveVoiceMode, type VoxideInitState } from "@/lib/voice/fallback";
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

export interface AssistantVoiceControlProps {
  /**
   * Receives text transcribed by the Gemini fallback. Callers should pass it
   * to the same submit path used for typed messages.
   */
  onTranscript?: (text: string) => void;
  /** Called when fallback voice fails, so the caller can focus the text input. */
  onFallbackError?: () => void;
  /** Disables starting a new fallback recording (e.g. while a turn is busy). */
  disabled?: boolean;
}

/**
 * Mic control for the assistant composer.
 *
 * Voxide stays the primary voice provider. When Voxide is disabled, has no
 * key, fails to start (403, out of credits, network) or errors mid-session,
 * the control switches to push-to-talk recording transcribed by the AI
 * engine (`NEXT_PUBLIC_AI_ENGINE_URL/transcribe`).
 */
export function AssistantVoiceControl({
  onTranscript,
  onFallbackError,
  disabled = false,
}: AssistantVoiceControlProps = {}) {
  const { t } = useTranslation();
  const { status, connect, disconnect, errorCode } = useVoxideVoice(ai);
  const [initState, setInitState] = useState<VoxideInitState>("idle");
  const [erroredInSession, setErroredInSession] = useState(false);

  // Mid-session errors are sticky: once Voxide errors (via status or errorCode),
  // stay on the fallback for the rest of this page session instead of flapping.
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

  const decision = resolveVoiceMode({
    voxideEnabled: VOXIDE_ENABLED,
    hasVoxideKey: HAS_VOXIDE_KEY && ai !== null,
    voxideInitState: initState,
    voxideStatus: status,
    voxideErrorCode: errorCode ?? null,
    voxideErroredInSession: erroredInSession || hasLiveError,
    hasAiEngineUrl: HAS_AI_ENGINE_URL,
  });

  if (decision.mode === "unavailable") return null;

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

  const active = ACTIVE_STATUSES.has(status);
  const label = active ? t("voice.stopVoice") : t("voice.startVoice");

  const handleClick = () => {
    if (active) {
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
        // 403 / out of credits / network: hand over to the fallback.
        setInitState("failed");
        setErroredInSession(true);
      });
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-label={label}
      title={label}
      data-voice-provider="voxide"
      className={`inline-flex size-10 shrink-0 items-center justify-center rounded-full border transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent active:scale-95 ${
        active
          ? "border-accent bg-accent/10 text-accent"
          : "border-border text-muted hover:border-accent/60 hover:text-accent"
      }`}
    >
      {active ? (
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
}
