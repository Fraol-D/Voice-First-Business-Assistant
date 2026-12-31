import {
  TINYASR_HELPER_URL,
  TINYASR_MT_WASM_URL,
  TINYASR_WASM_URL,
  TINYASR_WORKER_URL,
  TINYASR_WORKLET_URL,
  applyTinyAsrEvents,
  createEmptyTranscriptState,
  getTinyAsrModelForLocale,
  type TinyAsrLocale,
  type TinyAsrStreamEvent,
  type TinyAsrTranscriptState,
} from "./models";
import { normalizeTinyAsrTranscriptState } from "./normalize";
import {
  TinyAsrCacheError,
  canonicalCacheKey,
  fetchAndCacheAsset,
  getLanguageModelCacheOptions,
  getVadCacheOptions,
  gunzipBuffer,
  type AssetCacheStorage,
  type DownloadProgress,
} from "./cache";

export type TinyAsrPreparePhase = "downloading" | "loading";

export interface TinyAsrPrepareProgress extends DownloadProgress {
  phase: TinyAsrPreparePhase;
}

export interface EnsureReadyOptions {
  signal?: AbortSignal;
  onProgress?: (progress: TinyAsrPrepareProgress) => void;
  storage?: AssetCacheStorage;
}

interface PendingRequest {
  resolve: (data: WorkerMessage) => void;
  reject: (err: Error) => void;
}

interface WorkerMessage {
  type: string;
  id?: number | null;
  threads?: number;
  file?: string;
  ms?: number;
  events?: TinyAsrStreamEvent[];
  message?: string;
}

const WASM_APPROX_BYTES = 885_977;
const MT_WASM_APPROX_BYTES = 940_066;
const WORKER_APPROX_BYTES = 9_600;
const WORKLET_APPROX_BYTES = 2_100;

function resolveAbsoluteUrl(url: string): string {
  try {
    if (typeof globalThis.location?.href === "string") {
      return new URL(url, globalThis.location.href).href;
    }
  } catch {
    // ignore URL resolution failure
  }
  return url;
}

function canUseMultiThread(): boolean {
  return (
    typeof globalThis !== "undefined" &&
    Boolean((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated) &&
    typeof SharedArrayBuffer === "function"
  );
}

/**
 * Manages the dedicated TinyASR Web Worker, persistent browser model cache,
 * WASM runtime initialization, and live streaming recognition sessions.
 */
export class TinyAsrClient {
  private worker: Worker | null = null;
  private workerBlobUrl: string | null = null;
  private workerScriptBuf: ArrayBuffer | null = null;
  private workerInitialized = false;
  private initPromise: Promise<void> | null = null;
  private loadedModels = new Set<string>();
  private loadingModels = new Map<string, Promise<void>>();
  private nextReqId = 1;
  private pending = new Map<number, PendingRequest>();

  private activeLocale: TinyAsrLocale = "en";
  private transcriptState: TinyAsrTranscriptState = createEmptyTranscriptState();
  private onTranscriptListener: ((state: TinyAsrTranscriptState) => void) | null = null;
  private activeThreads = 1;

  get threads(): number {
    return this.activeThreads;
  }

  isModelLoadedInWorker(locale: TinyAsrLocale): boolean {
    const model = getTinyAsrModelForLocale(locale);
    return this.workerInitialized && this.loadedModels.has(model.file);
  }

  private ensureWorkerInstance(): Worker {
    if (this.worker) {
      return this.worker;
    }

    let workerUrl = TINYASR_WORKER_URL;
    if (
      this.workerScriptBuf &&
      this.workerScriptBuf.byteLength > 0 &&
      typeof Blob === "function" &&
      typeof URL !== "undefined" &&
      typeof URL.createObjectURL === "function"
    ) {
      this.workerBlobUrl = URL.createObjectURL(
        new Blob([this.workerScriptBuf], { type: "application/javascript" }),
      );
      workerUrl = this.workerBlobUrl;
    }

    const worker = new Worker(workerUrl);
    worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;

      if (msg.type === "events" && Array.isArray(msg.events)) {
        this.transcriptState = applyTinyAsrEvents(this.transcriptState, msg.events);
        this.onTranscriptListener?.(
          normalizeTinyAsrTranscriptState(this.transcriptState, this.activeLocale),
        );
        return;
      }

      if (msg.type === "error") {
        const error = new Error(msg.message || "TinyASR worker error");
        if (typeof msg.id === "number" && this.pending.has(msg.id)) {
          const req = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          req.reject(error);
        } else {
          this.rejectAllPending(error);
        }
        return;
      }

      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const req = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        req.resolve(msg);
      }
    };

    worker.onerror = (event: ErrorEvent) => {
      const err = new Error(event.message || "TinyASR Web Worker crashed");
      this.resetWorker(err);
    };

    this.worker = worker;
    return worker;
  }

  private rejectAllPending(error: Error): void {
    for (const [, req] of this.pending) {
      req.reject(error);
    }
    this.pending.clear();
  }

  private postRequest(
    payload: Record<string, unknown>,
    transfer: Transferable[] = [],
  ): Promise<WorkerMessage> {
    const worker = this.ensureWorkerInstance();
    const id = this.nextReqId++;

    return new Promise<WorkerMessage>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        worker.postMessage({ ...payload, id }, transfer);
      } catch (error) {
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /**
   * Ensures the WASM runtime, Silero VAD, and active locale's language model
   * are downloaded/cached and loaded into WASM memory.
   */
  async ensureReady(
    locale: TinyAsrLocale,
    options: EnsureReadyOptions = {},
  ): Promise<void> {
    const modelSpec = getTinyAsrModelForLocale(locale);
    if (this.workerInitialized && this.loadedModels.has(modelSpec.file)) {
      return;
    }

    const vadOpts = getVadCacheOptions();
    const langOpts = getLanguageModelCacheOptions(locale);

    // Track combined download progress across uncached assets (VAD + language model)
    const needInit = !this.workerInitialized;
    const progressTotals = {
      vadLoaded: 0,
      vadTotal: needInit ? vadOpts.approxBytes : 0,
      modelLoaded: 0,
      modelTotal: langOpts.approxBytes,
    };

    const emitDownloadProgress = () => {
      const totalBytes = Math.max(1, progressTotals.vadTotal + progressTotals.modelTotal);
      const loadedBytes = Math.min(
        totalBytes,
        progressTotals.vadLoaded + progressTotals.modelLoaded,
      );
      const percent = Math.min(100, Math.round((loadedBytes / totalBytes) * 100));
      options.onProgress?.({
        phase: "downloading",
        loadedBytes,
        totalBytes,
        percent,
      });
    };

    if (needInit) {
      if (!this.initPromise) {
        this.initPromise = (async () => {
          const useMt = canUseMultiThread();
          const threadCount = useMt
            ? Math.min(
                4,
                typeof navigator !== "undefined" && navigator.hardwareConcurrency
                  ? navigator.hardwareConcurrency
                  : 1,
              )
            : 1;

          const [wasmRes, vadRes, mtRes, workerScriptRes] = await Promise.all([
            fetchAndCacheAsset({
              cacheKey: canonicalCacheKey("runtime", "tinyasr.wasm"),
              urls: [TINYASR_WASM_URL],
              approxBytes: WASM_APPROX_BYTES,
              storage: options.storage,
              signal: options.signal,
            }),
            fetchAndCacheAsset({
              cacheKey: vadOpts.cacheKey,
              urls: vadOpts.urls,
              approxBytes: vadOpts.approxBytes,
              storage: options.storage,
              signal: options.signal,
              onProgress: (p) => {
                progressTotals.vadLoaded = p.loadedBytes;
                progressTotals.vadTotal = p.totalBytes;
                emitDownloadProgress();
              },
            }),
            useMt && threadCount > 1
              ? fetchAndCacheAsset({
                  cacheKey: canonicalCacheKey("runtime", "tinyasr-mt.wasm"),
                  urls: [TINYASR_MT_WASM_URL],
                  approxBytes: MT_WASM_APPROX_BYTES,
                  storage: options.storage,
                  signal: options.signal,
                }).catch(() => null)
              : Promise.resolve(null),
            // Cache worker & worklet scripts so reloaded pages can boot the worker 100% offline.
            fetchAndCacheAsset({
              cacheKey: canonicalCacheKey("runtime", "tinyasr-worker.js"),
              urls: [TINYASR_WORKER_URL],
              approxBytes: WORKER_APPROX_BYTES,
              storage: options.storage,
              signal: options.signal,
            }).catch(() => null),
            fetchAndCacheAsset({
              cacheKey: canonicalCacheKey("runtime", "pcm-worklet.js"),
              urls: [TINYASR_WORKLET_URL],
              approxBytes: WORKLET_APPROX_BYTES,
              storage: options.storage,
              signal: options.signal,
            }).catch(() => null),
          ]);

          if (options.signal?.aborted) {
            throw new TinyAsrCacheError("aborted", "Initialization cancelled.");
          }

          if (workerScriptRes) {
            this.workerScriptBuf = workerScriptRes.buffer;
          }

          options.onProgress?.({
            phase: "loading",
            loadedBytes: progressTotals.vadTotal + progressTotals.modelTotal,
            totalBytes: progressTotals.vadTotal + progressTotals.modelTotal,
            percent: 100,
          });

          const vadUnpacked = await gunzipBuffer(vadRes.buffer);
          const wasmBuf = wasmRes.buffer;
          const mtBuf = mtRes ? mtRes.buffer : null;

          const transfer: Transferable[] = [wasmBuf, vadUnpacked];
          if (mtBuf) {
            transfer.push(mtBuf);
          }

          const readyMsg = await this.postRequest(
            {
              type: "init",
              wasm: wasmBuf,
              vad: vadUnpacked,
              mt: mtBuf,
              threads: threadCount,
              helperUrl: mtBuf ? resolveAbsoluteUrl(TINYASR_HELPER_URL) : null,
            },
            transfer,
          );

          this.activeThreads = readyMsg.threads ?? 1;
          this.workerInitialized = true;
        })().catch((err) => {
          this.initPromise = null;
          throw err;
        });
      }

      await this.initPromise;
    }

    if (this.loadedModels.has(modelSpec.file)) {
      return;
    }

    const existingLoad = this.loadingModels.get(modelSpec.file);
    if (existingLoad) {
      await existingLoad;
      return;
    }

    const loadPromise = (async () => {
      const modelRes = await fetchAndCacheAsset({
        cacheKey: langOpts.cacheKey,
        urls: langOpts.urls,
        approxBytes: langOpts.approxBytes,
        storage: options.storage,
        signal: options.signal,
        onProgress: (p) => {
          progressTotals.modelLoaded = p.loadedBytes;
          progressTotals.modelTotal = p.totalBytes;
          emitDownloadProgress();
        },
      });

      if (options.signal?.aborted) {
        throw new TinyAsrCacheError("aborted", "Model load cancelled.");
      }

      options.onProgress?.({
        phase: "loading",
        loadedBytes: progressTotals.vadTotal + progressTotals.modelTotal,
        totalBytes: progressTotals.vadTotal + progressTotals.modelTotal,
        percent: 100,
      });

      const unpackedModel = await gunzipBuffer(modelRes.buffer);

      await this.postRequest(
        {
          type: "loadModel",
          file: modelSpec.file,
          buf: unpackedModel,
        },
        [unpackedModel],
      );

      this.loadedModels.add(modelSpec.file);
    })().finally(() => {
      this.loadingModels.delete(modelSpec.file);
    });

    this.loadingModels.set(modelSpec.file, loadPromise);
    await loadPromise;
  }

  async startSession(
    locale: TinyAsrLocale,
    onTranscript?: (state: TinyAsrTranscriptState) => void,
  ): Promise<void> {
    const modelSpec = getTinyAsrModelForLocale(locale);
    this.activeLocale = modelSpec.locale;
    this.transcriptState = createEmptyTranscriptState();
    this.onTranscriptListener = onTranscript ?? null;

    await this.postRequest({
      type: "start",
      file: modelSpec.file,
      lang: modelSpec.langCode,
    });
  }

  pushAudio(pcm16k: Float32Array): void {
    if (!this.worker || !this.workerInitialized || pcm16k.length === 0) {
      return;
    }
    this.worker.postMessage({ type: "audio", pcm: pcm16k }, [pcm16k.buffer]);
  }

  async finishSession(): Promise<TinyAsrTranscriptState> {
    if (!this.worker || !this.workerInitialized) {
      return normalizeTinyAsrTranscriptState(this.transcriptState, this.activeLocale);
    }

    await this.postRequest({ type: "stop" });
    const finalState = normalizeTinyAsrTranscriptState(
      this.transcriptState,
      this.activeLocale,
    );
    this.onTranscriptListener = null;
    return finalState;
  }

  async cancelSession(): Promise<void> {
    this.onTranscriptListener = null;
    this.transcriptState = createEmptyTranscriptState();

    if (!this.worker || !this.workerInitialized) {
      return;
    }

    try {
      await this.postRequest({ type: "cancel" });
    } catch {
      // Ignore cancel errors if worker was already torn down
    }
  }

  resetWorker(reason?: Error): void {
    const worker = this.worker;
    const blobUrl = this.workerBlobUrl;
    this.worker = null;
    this.workerBlobUrl = null;
    this.workerScriptBuf = null;
    this.workerInitialized = false;
    this.initPromise = null;
    this.loadedModels.clear();
    this.loadingModels.clear();
    this.onTranscriptListener = null;
    this.transcriptState = createEmptyTranscriptState();

    if (reason) {
      this.rejectAllPending(reason);
    } else {
      this.rejectAllPending(new Error("TinyASR worker reset"));
    }

    if (worker) {
      try {
        worker.terminate();
      } catch {
        // ignore
      }
    }

    if (blobUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {
        // ignore
      }
    }
  }
}

let sharedClient: TinyAsrClient | null = null;

export function getTinyAsrClient(): TinyAsrClient {
  if (!sharedClient) {
    sharedClient = new TinyAsrClient();
  }
  return sharedClient;
}
