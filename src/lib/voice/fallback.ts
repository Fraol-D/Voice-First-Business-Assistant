export type VoxideInitState = "idle" | "initializing" | "ready" | "failed";

export type VoiceProviderMode =
  | "voxide"
  | "tinyasr"
  | "gemini_fallback"
  | "unavailable";

export type FallbackReason =
  | "voxide_disabled"
  | "voxide_missing_key"
  | "voxide_init_failed"
  | "voxide_session_error"
  | "voxide_usage_limit";

export interface VoiceFallbackInput {
  /** Whether Voxide is enabled via NEXT_PUBLIC_VOXIDE_ENABLED (false disables Voxide). */
  voxideEnabled: boolean;
  /** Whether a non-empty NEXT_PUBLIC_VOXIDE_PUBLIC_KEY is configured. */
  hasVoxideKey: boolean;
  /** Initialization lifecycle state of the Voxide SDK client. */
  voxideInitState: VoxideInitState;
  /** Current Voxide session status reported by useVoxideVoice. */
  voxideStatus?: string | null;
  /** Optional error code surfaced by Voxide (e.g. "usage_limit"). */
  voxideErrorCode?: string | null;
  /** Sticky flag set when Voxide encounters an error mid-session. */
  voxideErroredInSession?: boolean;
  /** Whether on-device TinyASR WASM voice is enabled via NEXT_PUBLIC_TINYASR_ENABLED. */
  tinyAsrEnabled?: boolean;
  /** Whether the current browser supports WebAssembly + Worker + DecompressionStream + AudioContext + getUserMedia. */
  tinyAsrSupported?: boolean;
  /** Whether NEXT_PUBLIC_AI_ENGINE_URL is configured for Gemini transcription fallback. */
  hasAiEngineUrl: boolean;
}

export interface VoiceModeDecision {
  mode: VoiceProviderMode;
  reason?: FallbackReason;
  shouldUseFallback: boolean;
}

/**
 * Determines whether Voxide is configured via environment variables.
 */
export function isVoxideConfigured(
  voxideEnabled: boolean,
  publicKey: string | undefined | null,
): boolean {
  return voxideEnabled && Boolean(publicKey?.trim());
}

/**
 * Returns the reason Voxide cannot serve as the active voice provider, or null
 * when Voxide should remain primary.
 */
export function getVoxideFallbackReason(
  input: Omit<VoiceFallbackInput, "hasAiEngineUrl" | "tinyAsrEnabled" | "tinyAsrSupported">,
): FallbackReason | null {
  if (!input.voxideEnabled) {
    return "voxide_disabled";
  }

  if (!input.hasVoxideKey) {
    return "voxide_missing_key";
  }

  if (input.voxideErrorCode === "usage_limit") {
    return "voxide_usage_limit";
  }

  if (input.voxideInitState === "failed") {
    return "voxide_init_failed";
  }

  if (
    input.voxideStatus === "error" ||
    Boolean(input.voxideErrorCode) ||
    Boolean(input.voxideErroredInSession)
  ) {
    return "voxide_session_error";
  }

  return null;
}

/**
 * Pure decision function for choosing the active voice provider in priority order:
 * 1. Voxide (when explicitly enabled, keyed, and healthy)
 * 2. TinyASR on-device WebAssembly (when enabled and supported by browser — works offline, no AI engine URL required)
 * 3. Gemini server transcription fallback (when NEXT_PUBLIC_AI_ENGINE_URL is configured)
 * 4. Unavailable
 */
export function resolveVoiceMode(input: VoiceFallbackInput): VoiceModeDecision {
  const reason = getVoxideFallbackReason(input);

  if (reason === null) {
    return {
      mode: "voxide",
      shouldUseFallback: false,
    };
  }

  const tinyAsrEnabled = input.tinyAsrEnabled !== false;
  if (tinyAsrEnabled && input.tinyAsrSupported === true) {
    return {
      mode: "tinyasr",
      reason,
      shouldUseFallback: true,
    };
  }

  if (input.hasAiEngineUrl) {
    return {
      mode: "gemini_fallback",
      reason,
      shouldUseFallback: true,
    };
  }

  return {
    mode: "unavailable",
    reason,
    shouldUseFallback: false,
  };
}

/**
 * Convenience boolean wrapper around resolveVoiceMode.
 */
export function shouldUseFallbackVoice(input: VoiceFallbackInput): boolean {
  return resolveVoiceMode(input).shouldUseFallback;
}
