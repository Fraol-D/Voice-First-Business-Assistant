import {
  TINYASR_VAD_ASSET,
  getModelDownloadUrls,
  getTinyAsrModelForLocale,
  type TinyAsrLocale,
} from "./models";

export const TINYASR_CACHE_NAME = "meri-tinyasr-models-v1";
export const TINYASR_IDB_NAME = "meri-tinyasr-cache";
export const TINYASR_IDB_STORE = "models";

export type TinyAsrCacheErrorKind =
  | "offline_model_missing"
  | "model_download_failed"
  | "unsupported_decompression"
  | "aborted";

export class TinyAsrCacheError extends Error {
  readonly kind: TinyAsrCacheErrorKind;

  constructor(kind: TinyAsrCacheErrorKind, message: string) {
    super(message);
    this.name = "TinyAsrCacheError";
    this.kind = kind;
  }
}

export interface AssetCacheStorage {
  get(key: string): Promise<ArrayBuffer | null>;
  put(key: string, data: ArrayBuffer): Promise<void>;
  has(key: string): Promise<boolean>;
}

export interface DownloadProgress {
  loadedBytes: number;
  totalBytes: number;
  percent: number;
}

export function isGzipBuffer(data: ArrayBuffer | Uint8Array): boolean {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  return bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/**
 * Decompresses gzip payloads using the native browser DecompressionStream API.
 * If the payload is already uncompressed (e.g. server applied Content-Encoding: gzip),
 * it is returned unchanged.
 */
export async function gunzipBuffer(buf: ArrayBuffer): Promise<ArrayBuffer> {
  if (!isGzipBuffer(buf)) {
    return buf;
  }

  if (typeof DecompressionStream !== "function") {
    throw new TinyAsrCacheError(
      "unsupported_decompression",
      "This browser does not support native gzip decompression (DecompressionStream).",
    );
  }

  const stream = new Blob([buf])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

export function canonicalCacheKey(namespace: "models" | "runtime", file: string): string {
  return `https://tinyasr.meri.local/${namespace}/${file}`;
}

function openIndexedDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(TINYASR_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(TINYASR_IDB_STORE)) {
        db.createObjectStore(TINYASR_IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
  });
}

function createIndexedDbStorage(): AssetCacheStorage {
  return {
    async get(key: string): Promise<ArrayBuffer | null> {
      try {
        const db = await openIndexedDb();
        return await new Promise<ArrayBuffer | null>((resolve, reject) => {
          const tx = db.transaction(TINYASR_IDB_STORE, "readonly");
          const req = tx.objectStore(TINYASR_IDB_STORE).get(key);
          req.onsuccess = () => {
            const val = req.result;
            if (val instanceof ArrayBuffer) {
              resolve(val.slice(0));
            } else if (ArrayBuffer.isView(val)) {
              const view = new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
              resolve(view.slice().buffer);
            } else {
              resolve(null);
            }
          };
          req.onerror = () => reject(req.error);
          tx.oncomplete = () => db.close();
          tx.onabort = () => db.close();
        });
      } catch {
        return null;
      }
    },
    async put(key: string, data: ArrayBuffer): Promise<void> {
      try {
        const db = await openIndexedDb();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(TINYASR_IDB_STORE, "readwrite");
          tx.objectStore(TINYASR_IDB_STORE).put(data.slice(0), key);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
          tx.onabort = () => {
            db.close();
            reject(tx.error);
          };
        });
      } catch {
        // Non-fatal: cache write failure (e.g. private browsing quota) still allows in-memory session use.
      }
    },
    async has(key: string): Promise<boolean> {
      const value = await this.get(key);
      return value !== null && value.byteLength > 0;
    },
  };
}

function createCacheApiStorage(cacheStorage: CacheStorage): AssetCacheStorage {
  return {
    async get(key: string): Promise<ArrayBuffer | null> {
      try {
        const cache = await cacheStorage.open(TINYASR_CACHE_NAME);
        const match = await cache.match(key);
        if (!match) return null;
        const buf = await match.arrayBuffer();
        return buf.byteLength > 0 ? buf : null;
      } catch {
        return null;
      }
    },
    async put(key: string, data: ArrayBuffer): Promise<void> {
      try {
        const cache = await cacheStorage.open(TINYASR_CACHE_NAME);
        const response = new Response(data.slice(0), {
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Length": String(data.byteLength),
          },
        });
        await cache.put(key, response);
      } catch {
        // Non-fatal storage error
      }
    },
    async has(key: string): Promise<boolean> {
      try {
        const cache = await cacheStorage.open(TINYASR_CACHE_NAME);
        const match = await cache.match(key);
        return Boolean(match);
      } catch {
        return false;
      }
    },
  };
}

export function createMemoryStorage(): AssetCacheStorage {
  const store = new Map<string, ArrayBuffer>();
  return {
    async get(key: string): Promise<ArrayBuffer | null> {
      const val = store.get(key);
      return val ? val.slice(0) : null;
    },
    async put(key: string, data: ArrayBuffer): Promise<void> {
      store.set(key, data.slice(0));
    },
    async has(key: string): Promise<boolean> {
      const val = store.get(key);
      return Boolean(val && val.byteLength > 0);
    },
  };
}

let defaultStorageSingleton: AssetCacheStorage | null = null;

export function getDefaultAssetStorage(): AssetCacheStorage {
  if (defaultStorageSingleton) {
    return defaultStorageSingleton;
  }

  const hasCaches =
    typeof globalThis.caches !== "undefined" &&
    typeof globalThis.caches.open === "function";
  const hasIdb =
    typeof globalThis.indexedDB !== "undefined" &&
    typeof globalThis.indexedDB.open === "function";

  if (hasCaches && hasIdb) {
    const primary = createCacheApiStorage(globalThis.caches);
    const fallback = createIndexedDbStorage();
    defaultStorageSingleton = {
      async get(key) {
        const hit = await primary.get(key);
        if (hit) return hit;
        return fallback.get(key);
      },
      async put(key, data) {
        await primary.put(key, data);
        // Only write to IndexedDB if Cache API couldn't persist it
        const verified = await primary.has(key);
        if (!verified) {
          await fallback.put(key, data);
        }
      },
      async has(key) {
        if (await primary.has(key)) return true;
        return fallback.has(key);
      },
    };
  } else if (hasCaches) {
    defaultStorageSingleton = createCacheApiStorage(globalThis.caches);
  } else if (hasIdb) {
    defaultStorageSingleton = createIndexedDbStorage();
  } else {
    defaultStorageSingleton = createMemoryStorage();
  }

  return defaultStorageSingleton;
}

export interface FetchCachedAssetOptions {
  cacheKey: string;
  urls: readonly string[];
  approxBytes: number;
  storage?: AssetCacheStorage;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  isOnline?: () => boolean;
  onProgress?: (progress: DownloadProgress) => void;
}

function concatChunks(chunks: Uint8Array[], totalLength: number): ArrayBuffer {
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (
    error &&
    typeof error === "object" &&
    "name" in error &&
    (error as { name?: unknown }).name === "AbortError"
  ) {
    return true;
  }
  return false;
}

/**
 * Loads a binary asset from persistent browser cache if present; otherwise
 * streams it from the first working candidate URL, reporting byte-level
 * progress, and commits it to persistent cache only after full download.
 */
export async function fetchAndCacheAsset(
  options: FetchCachedAssetOptions,
): Promise<{ buffer: ArrayBuffer; fromCache: boolean }> {
  const storage = options.storage ?? getDefaultAssetStorage();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  const cached = await storage.get(options.cacheKey);
  if (cached && cached.byteLength > 0) {
    options.onProgress?.({
      loadedBytes: cached.byteLength,
      totalBytes: cached.byteLength,
      percent: 100,
    });
    return { buffer: cached, fromCache: true };
  }

  const online =
    options.isOnline?.() ??
    (typeof navigator !== "undefined" && typeof navigator.onLine === "boolean"
      ? navigator.onLine
      : true);

  if (!online) {
    throw new TinyAsrCacheError(
      "offline_model_missing",
      "You are offline and the voice model is not cached on this device yet.",
    );
  }

  let lastError: unknown = null;

  for (const url of options.urls) {
    if (options.signal?.aborted) {
      throw new TinyAsrCacheError("aborted", "Download cancelled.");
    }

    try {
      const response = await fetchImpl(url, {
        signal: options.signal,
        credentials: "omit",
      });

      if (!response.ok) {
        lastError = new Error(`HTTP ${response.status} for ${url}`);
        continue;
      }

      const contentLengthHeader = response.headers.get("content-length");
      const parsedLength = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : NaN;
      const totalBytes =
        Number.isFinite(parsedLength) && parsedLength > 0
          ? parsedLength
          : options.approxBytes;

      let buffer: ArrayBuffer;
      if (response.body && typeof response.body.getReader === "function") {
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let loadedBytes = 0;

        options.onProgress?.({
          loadedBytes: 0,
          totalBytes,
          percent: 0,
        });

        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (options.signal?.aborted) {
              throw new TinyAsrCacheError("aborted", "Download cancelled.");
            }
            if (value && value.byteLength > 0) {
              chunks.push(value);
              loadedBytes += value.byteLength;
              const effectiveTotal = Math.max(totalBytes, loadedBytes);
              const percent = Math.min(
                100,
                Math.round((loadedBytes / effectiveTotal) * 100),
              );
              options.onProgress?.({
                loadedBytes,
                totalBytes: effectiveTotal,
                percent,
              });
            }
          }
        } finally {
          reader.releaseLock();
        }

        if (loadedBytes === 0) {
          lastError = new Error(`Empty response body for ${url}`);
          continue;
        }

        buffer = concatChunks(chunks, loadedBytes);
      } else {
        buffer = await response.arrayBuffer();
        if (buffer.byteLength === 0) {
          lastError = new Error(`Empty response body for ${url}`);
          continue;
        }
        options.onProgress?.({
          loadedBytes: buffer.byteLength,
          totalBytes: buffer.byteLength,
          percent: 100,
        });
      }

      // Only cache after full download completes without abort
      if (options.signal?.aborted) {
        throw new TinyAsrCacheError("aborted", "Download cancelled.");
      }

      await storage.put(options.cacheKey, buffer);
      return { buffer, fromCache: false };
    } catch (error) {
      if (error instanceof TinyAsrCacheError && error.kind === "aborted") {
        throw error;
      }
      if (isAbortError(error, options.signal)) {
        throw new TinyAsrCacheError("aborted", "Download cancelled.");
      }
      lastError = error;
    }
  }

  const stillOffline =
    options.isOnline
      ? !options.isOnline()
      : typeof navigator !== "undefined" &&
        typeof navigator.onLine === "boolean" &&
        !navigator.onLine;

  if (stillOffline) {
    throw new TinyAsrCacheError(
      "offline_model_missing",
      "You are offline and the voice model is not cached on this device yet.",
    );
  }

  throw new TinyAsrCacheError(
    "model_download_failed",
    lastError instanceof Error
      ? lastError.message
      : "Failed to download TinyASR model.",
  );
}

export async function isLocaleCached(
  locale: TinyAsrLocale,
  storage: AssetCacheStorage = getDefaultAssetStorage(),
): Promise<boolean> {
  const model = getTinyAsrModelForLocale(locale);
  const [hasVad, hasModel] = await Promise.all([
    storage.has(canonicalCacheKey("models", TINYASR_VAD_ASSET.gzFile)),
    storage.has(canonicalCacheKey("models", model.gzFile)),
  ]);
  return hasVad && hasModel;
}

export function getVadCacheOptions(customBaseUrl?: string) {
  return {
    cacheKey: canonicalCacheKey("models", TINYASR_VAD_ASSET.gzFile),
    urls: getModelDownloadUrls(TINYASR_VAD_ASSET.gzFile, customBaseUrl),
    approxBytes: TINYASR_VAD_ASSET.approxBytes,
  };
}

export function getLanguageModelCacheOptions(
  locale: TinyAsrLocale,
  customBaseUrl?: string,
) {
  const model = getTinyAsrModelForLocale(locale);
  return {
    model,
    cacheKey: canonicalCacheKey("models", model.gzFile),
    urls: getModelDownloadUrls(model.gzFile, customBaseUrl),
    approxBytes: model.approxBytes,
  };
}
