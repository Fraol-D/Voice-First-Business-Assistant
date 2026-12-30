import { canonicalCacheKey, getDefaultAssetStorage } from "./cache";
import { TINYASR_WORKLET_URL } from "./models";

export const TINYASR_TARGET_SAMPLE_RATE = 16000;
export const TINYASR_CHUNK_SAMPLES = 640; // 40 ms at 16 kHz
export const SILENT_MIC_THRESHOLD = 0.001;
export const SILENT_MIC_CHECK_SAMPLES = TINYASR_TARGET_SAMPLE_RATE * 2; // 2 seconds
export const WORKLET_LOAD_TIMEOUT_MS = 1500;
const AUDIO_CONTEXT_RESUME_TIMEOUT_MS = 1500;

/**
 * Remembers when `audioWorklet.addModule()` stalls in this browser session
 * (e.g. headless Chromium, virtual audio capture, or buggy WebViews) so
 * subsequent captures skip straight to `ScriptProcessorNode` with zero delay.
 */
let audioWorkletKnownStalled = false;

export function resetAudioWorkletSupportCache(): void {
  audioWorkletKnownStalled = false;
}

export interface ResamplerState {
  ratio: number;
  phase: number;
  prevRaw: number;
  prevFiltered: number;
}

export function createResamplerState(
  inputSampleRate: number,
  targetSampleRate: number = TINYASR_TARGET_SAMPLE_RATE,
): ResamplerState {
  const safeInput =
    Number.isFinite(inputSampleRate) && inputSampleRate > 0
      ? inputSampleRate
      : targetSampleRate;
  const safeTarget =
    Number.isFinite(targetSampleRate) && targetSampleRate > 0
      ? targetSampleRate
      : TINYASR_TARGET_SAMPLE_RATE;

  return {
    ratio: safeInput / safeTarget,
    phase: 0,
    prevRaw: 0,
    prevFiltered: 0,
  };
}

/**
 * Pure 16 kHz mono resampler matching `public/tinyasr/pcm-worklet.js`:
 * 3-tap moving average anti-alias filter when downsampling by >= 2x,
 * followed by linear interpolation with continuous phase across blocks.
 */
export function resamplePcmTo16kHz(
  input: Float32Array,
  state: ResamplerState,
): Float32Array {
  const n = input.length;
  if (n === 0) {
    return new Float32Array(0);
  }

  const r = state.ratio;
  const filtered = new Float32Array(n);

  for (let j = 0; j < n; j++) {
    const a = j > 0 ? input[j - 1] : state.prevRaw;
    const b = input[j];
    const d = j + 1 < n ? input[j + 1] : input[j];
    filtered[j] = r >= 2 ? (a + b + d) / 3 : b;
  }

  const out: number[] = [];
  let t = state.phase;
  while (t < n - 1) {
    const k = Math.floor(t);
    const frac = t - k;
    const a = k < 0 ? state.prevFiltered : filtered[k];
    out.push(a + (filtered[k + 1] - a) * frac);
    t += r;
  }

  state.phase = t - n;
  state.prevRaw = input[n - 1];
  state.prevFiltered = filtered[n - 1];

  return Float32Array.from(out);
}

export function computePeakAmplitude(samples: Float32Array): number {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const abs = Math.abs(samples[i]);
    if (abs > peak) peak = abs;
  }
  return peak;
}

export interface MicrophoneCaptureStats {
  totalSamples: number;
  peakAmplitude: number;
  usedFallbackProcessor: boolean;
  reopenedWithBrowserProcessing: boolean;
}

export interface MicrophoneCaptureHandle {
  stopAndFlush: () => Promise<MicrophoneCaptureStats>;
  cancel: () => void;
  getStats: () => MicrophoneCaptureStats;
}

export interface StartMicrophoneCaptureOptions {
  onChunk: (pcm16k: Float32Array) => void;
  onSilentMicrophone?: () => void;
  onCaptureError?: (error: unknown) => void;
  workletUrl?: string;
  /** Maximum milliseconds to wait for `audioWorklet.addModule()` before falling back. */
  workletLoadTimeoutMs?: number;
}

interface ActiveGraph {
  stream: MediaStream;
  ctx: AudioContext;
  source: MediaStreamAudioSourceNode;
  workletNode: AudioWorkletNode | null;
  scriptNode: ScriptProcessorNode | null;
  silentGain: GainNode | null;
  flushFallback: (() => void) | null;
  usedFallbackProcessor: boolean;
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timerId: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timerId = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
  }
}

async function resolveCachedWorkletBlobUrl(): Promise<string | null> {
  if (
    typeof Blob !== "function" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return null;
  }
  try {
    const cached = await getDefaultAssetStorage().get(
      canonicalCacheKey("runtime", "pcm-worklet.js"),
    );
    if (!cached || cached.byteLength === 0) {
      return null;
    }
    return URL.createObjectURL(
      new Blob([cached], { type: "application/javascript" }),
    );
  } catch {
    return null;
  }
}

async function resumeContextSafely(ctx: AudioContext): Promise<void> {
  if (ctx.state !== "suspended") {
    return;
  }
  try {
    await withTimeout(
      ctx.resume(),
      AUDIO_CONTEXT_RESUME_TIMEOUT_MS,
      "AudioContext.resume",
    );
  } catch {
    // Non-fatal: continue if resume timed out in a virtual audio environment.
  }
}

function closeContextSafely(ctx: AudioContext): void {
  if (ctx.state !== "closed") {
    void ctx.close().catch(() => {});
  }
}

function stopStreamTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // ignore
    }
  }
}

function getAudioContextCtor(): typeof AudioContext {
  const g = globalThis as typeof globalThis & {
    webkitAudioContext?: typeof AudioContext;
  };
  const Ctor = g.AudioContext ?? g.webkitAudioContext;
  if (!Ctor) {
    const err = new Error("AudioContext is not supported in this browser.");
    err.name = "NotSupportedError";
    throw err;
  }
  return Ctor;
}

function teardownGraph(graph: ActiveGraph | null): void {
  if (!graph) return;

  try {
    if (graph.workletNode) {
      graph.workletNode.port.onmessage = null;
      graph.workletNode.disconnect();
    }
  } catch {
    // ignore disconnect errors
  }

  try {
    if (graph.scriptNode) {
      graph.scriptNode.onaudioprocess = null;
      graph.scriptNode.disconnect();
    }
  } catch {
    // ignore
  }

  try {
    graph.silentGain?.disconnect();
  } catch {
    // ignore
  }

  try {
    graph.source.disconnect();
  } catch {
    // ignore
  }

  for (const track of graph.stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // ignore
    }
  }

  if (graph.ctx.state !== "closed") {
    void graph.ctx.close().catch(() => {});
  }
}

async function openAudioGraph(
  rawAudio: boolean,
  workletUrl: string,
  workletLoadTimeoutMs: number,
  emitChunk: (pcm16k: Float32Array) => void,
): Promise<ActiveGraph> {
  if (
    typeof navigator === "undefined" ||
    typeof navigator.mediaDevices?.getUserMedia !== "function"
  ) {
    const err = new Error("Microphone capture is not supported in this browser.");
    err.name = "NotSupportedError";
    throw err;
  }

  const AudioCtx = getAudioContextCtor();
  // Always open at device native sample rate — forcing 16 kHz yields silence on some 48 kHz hardware.
  let ctx = new AudioCtx();
  let workletLoaded = false;

  // Prepare the AudioWorklet BEFORE opening getUserMedia so that if addModule()
  // stalls (e.g. headless Chromium or broken WebView audio threads), we time out
  // cleanly and fall back without losing leading speech from the microphone stream.
  if (
    !audioWorkletKnownStalled &&
    ctx.audioWorklet &&
    typeof ctx.audioWorklet.addModule === "function" &&
    typeof AudioWorkletNode === "function"
  ) {
    let blobUrl: string | null = null;
    try {
      blobUrl = await resolveCachedWorkletBlobUrl();
      const moduleUrl = blobUrl ?? workletUrl;
      await withTimeout(
        ctx.audioWorklet.addModule(moduleUrl),
        workletLoadTimeoutMs,
        "AudioWorklet.addModule",
      );
      workletLoaded = true;
    } catch (error) {
      if (error instanceof Error && error.message.includes("timed out")) {
        audioWorkletKnownStalled = true;
        // Replace the AudioContext so no lingering pending addModule job remains attached.
        closeContextSafely(ctx);
        ctx = new AudioCtx();
      }
      workletLoaded = false;
    } finally {
      if (blobUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(blobUrl);
      }
    }
  }

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: rawAudio
        ? {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          }
        : true,
    });
  } catch (error) {
    closeContextSafely(ctx);
    throw error;
  }

  try {
    const source = ctx.createMediaStreamSource(stream);

    if (workletLoaded && typeof AudioWorkletNode === "function") {
      try {
        const workletNode = new AudioWorkletNode(ctx, "tinyasr-pcm-processor", {
          numberOfInputs: 1,
          numberOfOutputs: 0,
          channelCount: 1,
        });
        workletNode.port.onmessage = (event: MessageEvent<Float32Array>) => {
          if (event.data instanceof Float32Array && event.data.length > 0) {
            emitChunk(event.data);
          }
        };
        source.connect(workletNode);
        await resumeContextSafely(ctx);
        return {
          stream,
          ctx,
          source,
          workletNode,
          scriptNode: null,
          silentGain: null,
          flushFallback: null,
          usedFallbackProcessor: false,
        };
      } catch {
        // Fall through cleanly to ScriptProcessorNode fallback
      }
    }

    // Legacy / stalled-worklet fallback for browsers, WebViews, and virtual audio devices
    const resampler = createResamplerState(ctx.sampleRate, TINYASR_TARGET_SAMPLE_RATE);
    const pending: number[] = [];
    const scriptNode = ctx.createScriptProcessor(4096, 1, 1);
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;

    const flushPending = () => {
      if (pending.length > 0) {
        const chunk = Float32Array.from(pending);
        pending.length = 0;
        emitChunk(chunk);
      }
    };

    scriptNode.onaudioprocess = (event: AudioProcessingEvent) => {
      const channel = event.inputBuffer.getChannelData(0);
      if (!channel || channel.length === 0) return;
      const resampled = resamplePcmTo16kHz(channel, resampler);
      for (let i = 0; i < resampled.length; i++) {
        pending.push(resampled[i]);
      }
      if (pending.length >= TINYASR_CHUNK_SAMPLES) {
        flushPending();
      }
    };

    source.connect(scriptNode);
    scriptNode.connect(silentGain);
    silentGain.connect(ctx.destination);

    await resumeContextSafely(ctx);

    return {
      stream,
      ctx,
      source,
      workletNode: null,
      scriptNode,
      silentGain,
      flushFallback: flushPending,
      usedFallbackProcessor: true,
    };
  } catch (error) {
    stopStreamTracks(stream);
    closeContextSafely(ctx);
    throw error;
  }
}

/**
 * Starts capturing real microphone audio and streaming 16 kHz mono Float32 PCM
 * chunks to `onChunk`. Automatically recovers if raw capture produces 2 seconds
 * of silence by reopening with browser audio processing enabled.
 */
export async function startMicrophoneCapture(
  options: StartMicrophoneCaptureOptions,
): Promise<MicrophoneCaptureHandle> {
  const workletUrl = options.workletUrl ?? TINYASR_WORKLET_URL;
  const workletLoadTimeoutMs =
    options.workletLoadTimeoutMs ?? WORKLET_LOAD_TIMEOUT_MS;

  let active = true;
  let graph: ActiveGraph | null = null;
  let rawMode = true;
  let reopening = false;
  let reopenedWithBrowserProcessing = false;
  let silentReported = false;

  let totalSamples = 0;
  let windowSamples = 0;
  let peakAmplitude = 0;
  let windowPeak = 0;

  const handleChunk = (pcm16k: Float32Array) => {
    if (!active) return;

    const chunkPeak = computePeakAmplitude(pcm16k);
    if (chunkPeak > peakAmplitude) peakAmplitude = chunkPeak;
    if (chunkPeak > windowPeak) windowPeak = chunkPeak;

    totalSamples += pcm16k.length;
    windowSamples += pcm16k.length;

    if (
      windowSamples >= SILENT_MIC_CHECK_SAMPLES &&
      windowPeak < SILENT_MIC_THRESHOLD &&
      !reopening
    ) {
      if (rawMode) {
        // Reopen with browser AGC / noise processing — fixes silent raw mic on some devices
        rawMode = false;
        reopening = true;
        reopenedWithBrowserProcessing = true;
        windowSamples = 0;
        windowPeak = 0;

        const prevGraph = graph;
        graph = null;
        teardownGraph(prevGraph);

        void openAudioGraph(false, workletUrl, workletLoadTimeoutMs, handleChunk)
          .then((nextGraph) => {
            reopening = false;
            if (!active) {
              teardownGraph(nextGraph);
              return;
            }
            graph = nextGraph;
          })
          .catch((error) => {
            reopening = false;
            if (active) {
              options.onCaptureError?.(error);
            }
          });
      } else if (!silentReported) {
        silentReported = true;
        options.onSilentMicrophone?.();
      }
    }

    options.onChunk(pcm16k);
  };

  graph = await openAudioGraph(true, workletUrl, workletLoadTimeoutMs, handleChunk);

  const getStats = (): MicrophoneCaptureStats => ({
    totalSamples,
    peakAmplitude,
    usedFallbackProcessor: graph?.usedFallbackProcessor ?? false,
    reopenedWithBrowserProcessing,
  });

  return {
    async stopAndFlush(): Promise<MicrophoneCaptureStats> {
      if (!active) {
        return getStats();
      }

      if (graph?.workletNode) {
        try {
          graph.workletNode.port.postMessage({ type: "flush" });
          // Give the worklet one audio quantum (~20-30 ms) to deliver final buffered samples
          await new Promise((resolve) => setTimeout(resolve, 35));
        } catch {
          // ignore
        }
      } else if (graph?.flushFallback) {
        try {
          graph.flushFallback();
        } catch {
          // ignore
        }
      }

      active = false;
      const stats = getStats();
      const currentGraph = graph;
      graph = null;
      teardownGraph(currentGraph);
      return stats;
    },

    cancel(): void {
      active = false;
      const currentGraph = graph;
      graph = null;
      teardownGraph(currentGraph);
    },

    getStats,
  };
}
