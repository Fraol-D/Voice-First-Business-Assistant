export const DEFAULT_BUSY_MESSAGE =
  "Meri is busy right now. Please try again in a minute.";

export const BUSY_BADGE_KEY = "assistant.busy";

export type BusyRetryState = {
  lastText: string;
  retryAfterSeconds: number;
  readyAtMs: number;
};

/**
 * Parses `retry_after_seconds` from a JSON payload or an HTTP `Retry-After`
 * header (integer seconds or HTTP-date). Returns a positive integer or undefined.
 */
export function parseRetryAfterSeconds(
  bodyValue: unknown,
  headerValue?: string | null,
  nowMs: number = Date.now(),
): number | undefined {
  if (
    typeof bodyValue === "number" &&
    Number.isFinite(bodyValue) &&
    bodyValue > 0
  ) {
    return Math.ceil(bodyValue);
  }
  if (typeof bodyValue === "string") {
    const trimmed = bodyValue.trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed) && parsed > 0) {
        return Math.ceil(parsed);
      }
    }
  }
  if (typeof headerValue === "string") {
    const trimmed = headerValue.trim();
    if (!trimmed) return undefined;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed) && parsed > 0) {
        return Math.ceil(parsed);
      }
    }
    const parsedDate = Date.parse(trimmed);
    if (Number.isFinite(parsedDate)) {
      const deltaSeconds = Math.ceil((parsedDate - nowMs) / 1000);
      if (deltaSeconds > 0) {
        return deltaSeconds;
      }
    }
  }
  return undefined;
}

export function createBusyRetryState(
  lastText: string,
  retryAfterSeconds?: number,
  nowMs: number = Date.now(),
): BusyRetryState {
  const sanitizedSeconds =
    typeof retryAfterSeconds === "number" &&
    Number.isFinite(retryAfterSeconds) &&
    retryAfterSeconds > 0
      ? Math.ceil(retryAfterSeconds)
      : 0;

  return {
    lastText: lastText.trim(),
    retryAfterSeconds: sanitizedSeconds,
    readyAtMs: nowMs + sanitizedSeconds * 1000,
  };
}

export function remainingRetrySeconds(
  state: BusyRetryState | null | undefined,
  nowMs: number = Date.now(),
): number {
  if (!state || state.retryAfterSeconds <= 0) return 0;
  const remainingMs = state.readyAtMs - nowMs;
  if (remainingMs <= 0) return 0;
  return Math.ceil(remainingMs / 1000);
}

export function canRetryBusyMessage(
  state: BusyRetryState | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!state || !state.lastText.trim()) return false;
  return remainingRetrySeconds(state, nowMs) === 0;
}

/**
 * Resends the last user text when the retry cooldown has elapsed (or when
 * `force` is true). Returns true if the submission was invoked.
 */
export async function retryBusyMessage(
  state: BusyRetryState | null | undefined,
  submit: (text: string) => void | Promise<void>,
  options?: { nowMs?: number; force?: boolean },
): Promise<boolean> {
  if (!state) return false;
  const text = state.lastText.trim();
  if (!text) return false;
  if (!options?.force && remainingRetrySeconds(state, options?.nowMs) > 0) {
    return false;
  }
  await submit(text);
  return true;
}

/**
 * Returns the localized friendly busy message when the server returned the
 * default English busy message or an empty string; preserves custom server
 * messages otherwise.
 */
export function resolveBusyDisplayMessage(
  serverMessage: string | null | undefined,
  localizedFallback: string,
): string {
  const trimmed = typeof serverMessage === "string" ? serverMessage.trim() : "";
  if (
    !trimmed ||
    trimmed.toLowerCase() === DEFAULT_BUSY_MESSAGE.toLowerCase()
  ) {
    return localizedFallback;
  }
  return trimmed;
}
