import { getTinyAsrModelBaseUrl } from "@/lib/config";

export type TinyAsrLocale = "en" | "am";

export interface TinyAsrAssetSpec {
  /** Logical filename after decompression (passed to TinyASR worker). */
  file: string;
  /** Gzipped remote filename on Hugging Face / mirror. */
  gzFile: string;
  /** Approximate compressed size in bytes (used if Content-Length is absent). */
  approxBytes: number;
}

export interface TinyAsrModelSpec extends TinyAsrAssetSpec {
  locale: TinyAsrLocale;
  /** Exact TinyASR language code passed to tinyasr_session_new. */
  langCode: "en" | "am";
}

export interface TinyAsrWord {
  text: string;
  start?: number;
  join?: boolean;
}

export type TinyAsrStreamEvent =
  | { type: "commit"; words: TinyAsrWord[] }
  | { type: "replace"; words: TinyAsrWord[] }
  | { type: "partial"; open: TinyAsrWord[]; tail: TinyAsrWord[] };

export interface TinyAsrTranscriptState {
  committedWords: TinyAsrWord[];
  openWords: TinyAsrWord[];
  tailWords: TinyAsrWord[];
  committedText: string;
  provisionalText: string;
  fullText: string;
}

export const DEFAULT_TINYASR_MODEL_BASE_URL =
  "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models";

export const FALLBACK_TINYASR_MODEL_BASE_URL =
  "https://dkaraush.github.io/tinyasr/models";

export const TINYASR_WASM_URL = "/tinyasr/tinyasr.wasm";
export const TINYASR_MT_WASM_URL = "/tinyasr/tinyasr-mt.wasm";
export const TINYASR_WORKER_URL = "/tinyasr/tinyasr-worker.js";
export const TINYASR_HELPER_URL = "/tinyasr/tinyasr-helper.js";
export const TINYASR_WORKLET_URL = "/tinyasr/pcm-worklet.js";

export const TINYASR_VAD_ASSET: TinyAsrAssetSpec = {
  file: "silero_vad.onnx",
  gzFile: "silero_vad.onnx.gz",
  approxBytes: 1_936_861,
};

/**
 * Language model mapping verified against TinyASR's official manifest:
 * - English ("en") is supported as a primary language in `en-ru-uk.tzf.gz`.
 * - Amharic ("am") has a dedicated TZF7 model in `am.tzf.gz` (Ge'ez + English CS).
 */
export const TINYASR_MODELS: Record<TinyAsrLocale, TinyAsrModelSpec> = {
  en: {
    locale: "en",
    file: "en-ru-uk.tzf",
    gzFile: "en-ru-uk.tzf.gz",
    langCode: "en",
    approxBytes: 33_400_935,
  },
  am: {
    locale: "am",
    file: "am.tzf",
    gzFile: "am.tzf.gz",
    langCode: "am",
    approxBytes: 36_730_123,
  },
};

export function normalizeTinyAsrLocale(locale: string | undefined | null): TinyAsrLocale {
  return locale?.toLowerCase().startsWith("am") ? "am" : "en";
}

export function getTinyAsrModelForLocale(locale: string | undefined | null): TinyAsrModelSpec {
  return TINYASR_MODELS[normalizeTinyAsrLocale(locale)];
}

export function getModelDownloadUrls(
  gzFile: string,
  customBaseUrl: string | undefined = getTinyAsrModelBaseUrl(),
): string[] {
  const candidates: string[] = [];
  const normalizedCustom = customBaseUrl?.trim().replace(/\/+$/, "");
  if (normalizedCustom) {
    candidates.push(`${normalizedCustom}/${gzFile}`);
  }
  candidates.push(`${DEFAULT_TINYASR_MODEL_BASE_URL}/${gzFile}`);
  candidates.push(`${FALLBACK_TINYASR_MODEL_BASE_URL}/${gzFile}`);

  return Array.from(new Set(candidates));
}

export interface TinyAsrEnvironment {
  hasWebAssembly: boolean;
  hasWorker: boolean;
  hasDecompressionStream: boolean;
  hasAudioContext: boolean;
  hasGetUserMedia: boolean;
}

export function detectTinyAsrEnvironment(): TinyAsrEnvironment {
  const g = globalThis as typeof globalThis & {
    webkitAudioContext?: typeof AudioContext;
  };
  return {
    hasWebAssembly:
      typeof g.WebAssembly === "object" &&
      typeof g.WebAssembly.Module === "function" &&
      typeof g.WebAssembly.Instance === "function",
    hasWorker: typeof g.Worker === "function",
    hasDecompressionStream: typeof g.DecompressionStream === "function",
    hasAudioContext:
      typeof g.AudioContext === "function" ||
      typeof g.webkitAudioContext === "function",
    hasGetUserMedia:
      typeof g.navigator !== "undefined" &&
      typeof g.navigator.mediaDevices?.getUserMedia === "function",
  };
}

export function isTinyAsrSupported(
  env: TinyAsrEnvironment = detectTinyAsrEnvironment(),
): boolean {
  return (
    env.hasWebAssembly &&
    env.hasWorker &&
    env.hasDecompressionStream &&
    env.hasAudioContext &&
    env.hasGetUserMedia
  );
}

/**
 * Joins TinyASR word tokens into clean command text, honoring `word.join`
 * (no preceding space) and converting newline formatting tokens into spaces.
 */
export function formatTinyAsrWords(words: readonly TinyAsrWord[]): string {
  let out = "";
  let needsSpace = false;

  for (const word of words) {
    const raw = word?.text ?? "";
    if (!raw) continue;

    if (raw === "\n" || raw === "\n\n") {
      if (out.length > 0) {
        needsSpace = true;
      }
      continue;
    }

    const piece = raw.replace(/\s+/g, " ").trim();
    if (!piece) continue;

    if (out.length > 0 && (needsSpace || !word.join)) {
      out += " ";
    }
    out += piece;
    needsSpace = false;
  }

  return out.trim();
}

export function createEmptyTranscriptState(): TinyAsrTranscriptState {
  return {
    committedWords: [],
    openWords: [],
    tailWords: [],
    committedText: "",
    provisionalText: "",
    fullText: "",
  };
}

export function applyTinyAsrEvents(
  prev: TinyAsrTranscriptState,
  events: readonly TinyAsrStreamEvent[],
): TinyAsrTranscriptState {
  let committedWords = prev.committedWords;
  let openWords = prev.openWords;
  let tailWords = prev.tailWords;

  for (const event of events) {
    if (!event || typeof event !== "object") continue;

    if (event.type === "commit") {
      committedWords = [...committedWords, ...(event.words ?? [])];
      openWords = [];
      tailWords = [];
    } else if (event.type === "replace") {
      committedWords = [...(event.words ?? [])];
      openWords = [];
      tailWords = [];
    } else if (event.type === "partial") {
      openWords = [...(event.open ?? [])];
      tailWords = [...(event.tail ?? [])];
    }
  }

  const committedText = formatTinyAsrWords([...committedWords, ...openWords]);
  const provisionalText = formatTinyAsrWords(tailWords);
  const fullText = formatTinyAsrWords([...committedWords, ...openWords, ...tailWords]);

  return {
    committedWords,
    openWords,
    tailWords,
    committedText,
    provisionalText,
    fullText,
  };
}
