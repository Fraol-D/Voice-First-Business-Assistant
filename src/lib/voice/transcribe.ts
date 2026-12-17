import {
  DEFAULT_BUSY_MESSAGE,
  parseRetryAfterSeconds,
} from "@/lib/assistant/busy";
import { getAiEngineUrl } from "@/lib/config";
import { MAX_AUDIO_BYTES, filenameForMimeType } from "@/lib/voice/media";

export const TRANSCRIBE_TIMEOUT_MS = 30_000;

export type TranscribeErrorCode =
  | "config"
  | "invalid_audio"
  | "audio_too_large"
  | "provider_busy"
  | "transcription_unavailable"
  | "empty_transcript"
  | "timeout"
  | "network"
  | "unknown";

export type TranscribeSuccess = {
  ok: true;
  text: string;
  status: number;
};

export type TranscribeFailure = {
  ok: false;
  error: TranscribeErrorCode;
  message: string;
  retryAfterSeconds?: number;
  status?: number;
};

export type TranscribeResult = TranscribeSuccess | TranscribeFailure;

export interface TranscribeAudioOptions {
  durationMs?: number;
  mimeType?: string;
  filename?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  baseUrl?: string;
}

type TranscribePayload = {
  text?: unknown;
  error?: unknown;
  message?: unknown;
  detail?: unknown;
  retry_after_seconds?: unknown;
};

async function readJsonSafe(response: Response): Promise<TranscribePayload | null> {
  try {
    const raw = await response.text();
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as TranscribePayload;
    }
    return null;
  } catch {
    return null;
  }
}

function mapHttpFailure(
  status: number,
  payload: TranscribePayload | null,
  retryAfterHeader?: string | null,
): TranscribeFailure {
  const serverError =
    typeof payload?.error === "string" ? payload.error.trim() : "";

  if (status === 413 || serverError === "audio_too_large") {
    return {
      ok: false,
      error: "audio_too_large",
      message: "Recording is too large. Please keep it shorter or type your message.",
      status,
    };
  }

  if (status === 400 || serverError === "invalid_audio") {
    return {
      ok: false,
      error: "invalid_audio",
      message: "Could not process that audio recording. Please try again or type your message.",
      status,
    };
  }

  if (serverError === "provider_busy" || status === 429) {
    const serverMessage =
      typeof payload?.message === "string" && payload.message.trim()
        ? payload.message.trim()
        : DEFAULT_BUSY_MESSAGE;
    const retryAfterSeconds = parseRetryAfterSeconds(
      payload?.retry_after_seconds,
      retryAfterHeader,
    );
    return {
      ok: false,
      error: "provider_busy",
      message: serverMessage,
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
      status,
    };
  }

  if (status === 503 || serverError === "transcription_unavailable") {
    return {
      ok: false,
      error: "transcription_unavailable",
      message: "Voice transcription is temporarily unavailable. Please type your message instead.",
      status,
    };
  }

  return {
    ok: false,
    error: "unknown",
    message: "Voice transcription failed. Please try again or type your message.",
    status,
  };
}

/**
 * Uploads recorded audio to `{NEXT_PUBLIC_AI_ENGINE_URL}/transcribe` as
 * multipart/form-data and maps responses into a clear typed result.
 */
export async function transcribeAudio(
  audio: Blob,
  options: TranscribeAudioOptions = {},
): Promise<TranscribeResult> {
  const baseUrl = (options.baseUrl ?? getAiEngineUrl())?.trim().replace(/\/+$/, "");
  if (!baseUrl) {
    return {
      ok: false,
      error: "config",
      message: "AI engine URL is not configured. Set NEXT_PUBLIC_AI_ENGINE_URL and restart the app.",
    };
  }

  if (audio.size === 0) {
    return {
      ok: false,
      error: "invalid_audio",
      message: "No audio was captured. Please try speaking again or type your message.",
    };
  }

  if (audio.size > MAX_AUDIO_BYTES) {
    return {
      ok: false,
      error: "audio_too_large",
      message: "Recording is too large (max 5 MB). Please keep it shorter or type your message.",
    };
  }

  const resolvedMime = options.mimeType || audio.type || "audio/webm";
  const filename = options.filename || filenameForMimeType(resolvedMime);

  const formData = new FormData();
  formData.append("audio", audio, filename);

  if (
    typeof options.durationMs === "number" &&
    Number.isFinite(options.durationMs)
  ) {
    const roundedDurationMs = Math.round(options.durationMs);
    if (roundedDurationMs > 0) {
      formData.append("duration_ms", String(roundedDurationMs));
    }
  }

  const timeoutMs = options.timeoutMs ?? TRANSCRIBE_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort();
  };

  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort();
    } else {
      options.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let response: Response;
  try {
    response = await fetch(`${baseUrl}/transcribe`, {
      method: "POST",
      headers: {
        Accept: "application/json",
      },
      body: formData,
      signal: controller.signal,
    });
  } catch {
    if (timedOut) {
      return {
        ok: false,
        error: "timeout",
        message: "Voice transcription timed out. Please try again or type your message.",
      };
    }
    return {
      ok: false,
      error: "network",
      message: "Unable to reach the transcription service. Please try again or type your message.",
    };
  } finally {
    clearTimeout(timeoutId);
    if (options.signal) {
      options.signal.removeEventListener("abort", onExternalAbort);
    }
  }

  const payload = await readJsonSafe(response);

  if (!response.ok) {
    return mapHttpFailure(
      response.status,
      payload,
      response.headers.get("Retry-After"),
    );
  }

  const text = typeof payload?.text === "string" ? payload.text.trim() : "";
  if (!text) {
    return {
      ok: false,
      error: "empty_transcript",
      message: "Didn't catch that. Please try speaking again or type your message.",
      status: response.status,
    };
  }

  return {
    ok: true,
    text,
    status: response.status,
  };
}
