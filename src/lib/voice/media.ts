export const SUPPORTED_AUDIO_MIME_TYPES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg",
  "audio/mp4",
] as const;

export const MAX_RECORDING_SECONDS = 30;
export const MAX_AUDIO_BYTES = 5 * 1024 * 1024;

export type RecorderFailureKind =
  | "permission_denied"
  | "no_microphone"
  | "unsupported"
  | "recording_failed";

/**
 * Selects the first MediaRecorder MIME type supported by the current browser.
 */
export function pickSupportedMimeType(
  isTypeSupported?: (mimeType: string) => boolean,
): string | undefined {
  const checker =
    isTypeSupported ??
    (typeof MediaRecorder !== "undefined" &&
    typeof MediaRecorder.isTypeSupported === "function"
      ? (mimeType: string) => MediaRecorder.isTypeSupported(mimeType)
      : undefined);

  if (!checker) {
    return undefined;
  }

  for (const mimeType of SUPPORTED_AUDIO_MIME_TYPES) {
    try {
      if (checker(mimeType)) {
        return mimeType;
      }
    } catch {
      // Ignore browser-specific errors from isTypeSupported
    }
  }

  return undefined;
}

/**
 * Derives an audio file extension matching the recorded MIME type.
 */
export function extensionForMimeType(mimeType: string | undefined): string {
  const normalized = (mimeType ?? "").toLowerCase().split(";")[0]?.trim() ?? "";

  switch (normalized) {
    case "audio/webm":
      return "webm";
    case "audio/ogg":
      return "ogg";
    case "audio/mp4":
      return "mp4";
    case "audio/mpeg":
      return "mp3";
    case "audio/wav":
    case "audio/x-wav":
      return "wav";
    default:
      return "webm";
  }
}

export function filenameForMimeType(mimeType: string | undefined): string {
  return `recording.${extensionForMimeType(mimeType)}`;
}

/**
 * Classifies MediaDevices / MediaRecorder errors into user-actionable categories.
 */
export function classifyRecorderError(error: unknown): RecorderFailureKind {
  const name =
    error &&
    typeof error === "object" &&
    "name" in error &&
    typeof (error as { name?: unknown }).name === "string"
      ? (error as { name: string }).name
      : "";

  if (
    name === "NotAllowedError" ||
    name === "PermissionDeniedError" ||
    name === "SecurityError"
  ) {
    return "permission_denied";
  }

  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "no_microphone";
  }

  if (name === "NotSupportedError") {
    return "unsupported";
  }

  return "recording_failed";
}

/**
 * Formats recording elapsed seconds as M:SS (e.g. 0:07, 0:30).
 */
export function formatElapsedSeconds(seconds: number): string {
  const clamped = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

/**
 * Returns a monotonic timestamp in milliseconds (performance.now() when
 * available, falling back to Date.now()) so wall-clock adjustments cannot
 * produce zero or negative recording durations.
 */
export function monotonicNow(): number {
  if (
    typeof globalThis.performance !== "undefined" &&
    typeof globalThis.performance.now === "function"
  ) {
    return globalThis.performance.now();
  }
  return Date.now();
}

/**
 * Computes a positive integer duration in milliseconds between monotonic
 * start and stop timestamps, or 0 when the duration is unknown/non-positive.
 */
export function measureRecordingDurationMs(
  startedAt: number | null,
  stoppedAt: number = monotonicNow(),
): number {
  if (
    startedAt === null ||
    !Number.isFinite(startedAt) ||
    !Number.isFinite(stoppedAt)
  ) {
    return 0;
  }
  const elapsed = stoppedAt - startedAt;
  if (elapsed <= 0) {
    return 0;
  }
  return Math.max(1, Math.round(elapsed));
}
