import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import {
  DEFAULT_TINYASR_MODEL_BASE_URL,
  FALLBACK_TINYASR_MODEL_BASE_URL,
  TINYASR_MODELS,
  TINYASR_VAD_ASSET,
  applyTinyAsrEvents,
  createEmptyTranscriptState,
  formatTinyAsrWords,
  getModelDownloadUrls,
  getTinyAsrModelForLocale,
  isTinyAsrSupported,
  normalizeTinyAsrLocale,
} from "./tinyasr/models";
import {
  TinyAsrCacheError,
  canonicalCacheKey,
  createMemoryStorage,
  fetchAndCacheAsset,
  gunzipBuffer,
  isGzipBuffer,
  isLocaleCached,
} from "./tinyasr/cache";
import {
  computePeakAmplitude,
  createResamplerState,
  resamplePcmTo16kHz,
  resetAudioWorkletSupportCache,
  startMicrophoneCapture,
} from "./tinyasr/audio";
import {
  normalizeEnglishTinyAsrTranscript,
  normalizeTinyAsrTranscript,
  normalizeTinyAsrTranscriptState,
} from "./tinyasr/normalize";
import { TinyAsrClient } from "./tinyasr/client";

test("maps Meri locales to the verified TinyASR model files and language codes", () => {
  assert.equal(normalizeTinyAsrLocale("en"), "en");
  assert.equal(normalizeTinyAsrLocale("en-US"), "en");
  assert.equal(normalizeTinyAsrLocale("am"), "am");
  assert.equal(normalizeTinyAsrLocale("am-ET"), "am");
  assert.equal(normalizeTinyAsrLocale("AM"), "am");
  assert.equal(normalizeTinyAsrLocale(undefined), "en");
  assert.equal(normalizeTinyAsrLocale("fr"), "en");

  const enModel = getTinyAsrModelForLocale("en");
  assert.equal(enModel.file, "en-ru-uk.tzf");
  assert.equal(enModel.gzFile, "en-ru-uk.tzf.gz");
  assert.equal(enModel.langCode, "en");

  const amModel = getTinyAsrModelForLocale("am");
  assert.equal(amModel.file, "am.tzf");
  assert.equal(amModel.gzFile, "am.tzf.gz");
  assert.equal(amModel.langCode, "am");
});

test("builds deduplicated candidate model URLs with custom base URL override first", () => {
  const defaultUrls = getModelDownloadUrls("en-ru-uk.tzf.gz", undefined);
  assert.deepEqual(defaultUrls, [
    `${DEFAULT_TINYASR_MODEL_BASE_URL}/en-ru-uk.tzf.gz`,
    `${FALLBACK_TINYASR_MODEL_BASE_URL}/en-ru-uk.tzf.gz`,
  ]);

  const customUrls = getModelDownloadUrls(
    "am.tzf.gz",
    "https://cdn.example.com/tinyasr///",
  );
  assert.deepEqual(customUrls, [
    "https://cdn.example.com/tinyasr/am.tzf.gz",
    `${DEFAULT_TINYASR_MODEL_BASE_URL}/am.tzf.gz`,
    `${FALLBACK_TINYASR_MODEL_BASE_URL}/am.tzf.gz`,
  ]);

  // Deduplicates when custom URL matches default Hugging Face URL
  const deduped = getModelDownloadUrls(
    "silero_vad.onnx.gz",
    DEFAULT_TINYASR_MODEL_BASE_URL,
  );
  assert.deepEqual(deduped, [
    `${DEFAULT_TINYASR_MODEL_BASE_URL}/silero_vad.onnx.gz`,
    `${FALLBACK_TINYASR_MODEL_BASE_URL}/silero_vad.onnx.gz`,
  ]);
});

test("isTinyAsrSupported requires all native WebAssembly + audio APIs", () => {
  const fullEnv = {
    hasWebAssembly: true,
    hasWorker: true,
    hasDecompressionStream: true,
    hasAudioContext: true,
    hasGetUserMedia: true,
  };
  assert.equal(isTinyAsrSupported(fullEnv), true);

  assert.equal(
    isTinyAsrSupported({ ...fullEnv, hasWebAssembly: false }),
    false,
  );
  assert.equal(isTinyAsrSupported({ ...fullEnv, hasWorker: false }), false);
  assert.equal(
    isTinyAsrSupported({ ...fullEnv, hasDecompressionStream: false }),
    false,
  );
  assert.equal(
    isTinyAsrSupported({ ...fullEnv, hasAudioContext: false }),
    false,
  );
  assert.equal(
    isTinyAsrSupported({ ...fullEnv, hasGetUserMedia: false }),
    false,
  );
});

test("formatTinyAsrWords respects join flags, punctuation, newlines, and Amharic Ge'ez script", () => {
  assert.equal(
    formatTinyAsrWords([
      { text: "I" },
      { text: "sold" },
      { text: "3" },
      { text: "shirts" },
      { text: ".", join: true },
      { text: "\n" },
      { text: "for" },
      { text: "900" },
      { text: "birr" },
    ]),
    "I sold 3 shirts. for 900 birr",
  );

  assert.equal(
    formatTinyAsrWords([
      { text: "ሶስት" },
      { text: "ሸሚዞችን" },
      { text: "በ900" },
      { text: "ብር" },
      { text: "ሸጥኩ" },
      { text: "።", join: true },
    ]),
    "ሶስት ሸሚዞችን በ900 ብር ሸጥኩ።",
  );

  assert.equal(formatTinyAsrWords([]), "");
});

test("applyTinyAsrEvents handles partial, commit, and replace streaming events", () => {
  let state = createEmptyTranscriptState();

  state = applyTinyAsrEvents(state, [
    {
      type: "partial",
      open: [{ text: "Sold" }, { text: "three" }],
      tail: [{ text: "shirt" }],
    },
  ]);
  assert.equal(state.committedText, "Sold three");
  assert.equal(state.provisionalText, "shirt");
  assert.equal(state.fullText, "Sold three shirt");

  state = applyTinyAsrEvents(state, [
    {
      type: "commit",
      words: [{ text: "Sold" }, { text: "3" }, { text: "shirts" }],
    },
  ]);
  assert.equal(state.committedText, "Sold 3 shirts");
  assert.equal(state.provisionalText, "");
  assert.equal(state.fullText, "Sold 3 shirts");

  state = applyTinyAsrEvents(state, [
    {
      type: "replace",
      words: [
        { text: "Sold" },
        { text: "3" },
        { text: "shirts" },
        { text: "for" },
        { text: "900" },
        { text: "birr" },
      ],
    },
  ]);
  assert.equal(state.fullText, "Sold 3 shirts for 900 birr");
});

test("resamplePcmTo16kHz downsamples 48 kHz to 16 kHz accurately across chunk boundaries", () => {
  const state = createResamplerState(48000, 16000);
  assert.equal(state.ratio, 3);

  // Constant DC signal should remain ~0.5 after 3-tap average + linear interpolation
  const block1 = new Float32Array(4800).fill(0.5);
  const block2 = new Float32Array(4800).fill(0.5);

  const out1 = resamplePcmTo16kHz(block1, state);
  const out2 = resamplePcmTo16kHz(block2, state);
  const totalOut = out1.length + out2.length;

  // 9600 samples at 48 kHz -> ~3200 samples at 16 kHz (within 2 samples for edge phase)
  assert.ok(
    Math.abs(totalOut - 3200) <= 2,
    `expected ~3200 resampled samples, got ${totalOut}`,
  );
  // Steady-state samples after first boundary sample should equal 0.5
  for (let i = 2; i < out1.length; i++) {
    assert.ok(Math.abs(out1[i] - 0.5) < 1e-5);
  }
  for (let i = 0; i < out2.length; i++) {
    assert.ok(Math.abs(out2[i] - 0.5) < 1e-5);
  }

  assert.equal(computePeakAmplitude(new Float32Array([0, -0.75, 0.25])), 0.75);
  assert.equal(computePeakAmplitude(new Float32Array(0)), 0);
});

test("isGzipBuffer and gunzipBuffer handle compressed and uncompressed payloads", async () => {
  const payload = new TextEncoder().encode("TinyASR model bytes payload 12345");
  const compressed = gzipSync(payload);
  const gzArrayBuffer = compressed.buffer.slice(
    compressed.byteOffset,
    compressed.byteOffset + compressed.byteLength,
  );

  assert.equal(isGzipBuffer(gzArrayBuffer), true);
  assert.equal(isGzipBuffer(payload), false);

  const unpacked = await gunzipBuffer(gzArrayBuffer);
  assert.deepEqual(new Uint8Array(unpacked), payload);

  // Plain buffer passes through unchanged
  const plainBuf = payload.buffer.slice(
    payload.byteOffset,
    payload.byteOffset + payload.byteLength,
  );
  const passthrough = await gunzipBuffer(plainBuf);
  assert.deepEqual(new Uint8Array(passthrough), payload);
});

test("fetchAndCacheAsset downloads with byte progress, caches persistently, and serves offline hits", async () => {
  const storage = createMemoryStorage();
  const key = canonicalCacheKey("models", TINYASR_MODELS.en.gzFile);
  const chunkA = new Uint8Array([0x1f, 0x8b, 1, 2, 3, 4]);
  const chunkB = new Uint8Array([5, 6, 7, 8]);
  const totalBytes = chunkA.byteLength + chunkB.byteLength;

  let fetchCalls = 0;
  const mockFetch = (async () => {
    fetchCalls += 1;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunkA);
        controller.enqueue(chunkB);
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "Content-Length": String(totalBytes) },
    });
  }) as unknown as typeof fetch;

  const progressEvents: number[] = [];
  const first = await fetchAndCacheAsset({
    cacheKey: key,
    urls: ["https://primary.test/en-ru-uk.tzf.gz"],
    approxBytes: totalBytes,
    storage,
    fetchImpl: mockFetch,
    isOnline: () => true,
    onProgress: (p) => progressEvents.push(p.percent),
  });

  assert.equal(first.fromCache, false);
  assert.equal(fetchCalls, 1);
  assert.equal(first.buffer.byteLength, totalBytes);
  assert.ok(progressEvents.includes(0));
  assert.ok(progressEvents.includes(60));
  assert.ok(progressEvents.includes(100));

  // Second request works completely offline with zero network calls
  const second = await fetchAndCacheAsset({
    cacheKey: key,
    urls: ["https://primary.test/en-ru-uk.tzf.gz"],
    approxBytes: totalBytes,
    storage,
    fetchImpl: (() => {
      throw new Error("Network should not be called for cached asset");
    }) as unknown as typeof fetch,
    isOnline: () => false,
  });

  assert.equal(second.fromCache, true);
  assert.deepEqual(
    new Uint8Array(second.buffer),
    new Uint8Array([0x1f, 0x8b, 1, 2, 3, 4, 5, 6, 7, 8]),
  );

  // isLocaleCached checks both VAD and language model
  assert.equal(await isLocaleCached("en", storage), false);
  await storage.put(
    canonicalCacheKey("models", TINYASR_VAD_ASSET.gzFile),
    new Uint8Array([1, 2, 3]).buffer,
  );
  assert.equal(await isLocaleCached("en", storage), true);
  assert.equal(await isLocaleCached("am", storage), false);
});

test("fetchAndCacheAsset falls over to mirror, reports offline errors, and never caches aborted downloads", async () => {
  const storage = createMemoryStorage();
  const key = canonicalCacheKey("models", "am.tzf.gz");

  // Offline without cache -> offline_model_missing
  await assert.rejects(
    () =>
      fetchAndCacheAsset({
        cacheKey: key,
        urls: ["https://primary.test/am.tzf.gz"],
        approxBytes: 100,
        storage,
        isOnline: () => false,
      }),
    (err: unknown) =>
      err instanceof TinyAsrCacheError && err.kind === "offline_model_missing",
  );

  // Aborted download -> aborted error and cache stays empty
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () =>
      fetchAndCacheAsset({
        cacheKey: key,
        urls: ["https://primary.test/am.tzf.gz"],
        approxBytes: 100,
        storage,
        signal: controller.signal,
        isOnline: () => true,
      }),
    (err: unknown) => err instanceof TinyAsrCacheError && err.kind === "aborted",
  );
  assert.equal(await storage.has(key), false);

  // Mirror failover when primary returns 503
  const seenUrls: string[] = [];
  const mirrorFetch = (async (url: string | URL) => {
    const s = String(url);
    seenUrls.push(s);
    if (s.includes("primary")) {
      return new Response("unavailable", { status: 503 });
    }
    return new Response(new Uint8Array([0x1f, 0x8b, 9, 9]), { status: 200 });
  }) as unknown as typeof fetch;

  const res = await fetchAndCacheAsset({
    cacheKey: key,
    urls: ["https://primary.test/am.tzf.gz", "https://mirror.test/am.tzf.gz"],
    approxBytes: 4,
    storage,
    fetchImpl: mirrorFetch,
    isOnline: () => true,
  });

  assert.deepEqual(seenUrls, [
    "https://primary.test/am.tzf.gz",
    "https://mirror.test/am.tzf.gz",
  ]);
  assert.equal(res.fromCache, false);
  assert.equal(await storage.has(key), true);
});

test("startMicrophoneCapture times out a hung audioWorklet.addModule and falls back to ScriptProcessorNode before opening mic", async () => {
  resetAudioWorkletSupportCache();

  const origNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const origAudioContext = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  const origAudioWorkletNode = Object.getOwnPropertyDescriptor(
    globalThis,
    "AudioWorkletNode",
  );

  let addModuleCalls = 0;
  let gumCalls = 0;
  const order: string[] = [];
  const emitted: Float32Array[] = [];
  type FakeAudioProcessHandler = (ev: {
    inputBuffer: { getChannelData: (c: number) => Float32Array };
  }) => void;
  const scriptHolder: { callback: FakeAudioProcessHandler | null } = {
    callback: null,
  };

  class FakeAudioContext {
    state: AudioContextState = "running";
    sampleRate = 48000;
    destination = {};
    audioWorklet = {
      addModule: () => {
        addModuleCalls += 1;
        order.push("addModule");
        // Never resolves or rejects — reproduces the Chromium AudioWorklet hang
        return new Promise<void>(() => {});
      },
    };
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }
    createScriptProcessor() {
      const node = {
        connect() {},
        disconnect() {},
        set onaudioprocess(fn: FakeAudioProcessHandler | null) {
          scriptHolder.callback = fn;
        },
        get onaudioprocess() {
          return scriptHolder.callback;
        },
      };
      return node;
    }
    createGain() {
      return { gain: { value: 1 }, connect() {}, disconnect() {} };
    }
    async resume() {
      this.state = "running";
    }
    async close() {
      this.state = "closed";
    }
  }

  Object.defineProperty(globalThis, "AudioContext", {
    configurable: true,
    value: FakeAudioContext,
  });
  Object.defineProperty(globalThis, "AudioWorkletNode", {
    configurable: true,
    value: class FakeAudioWorkletNode {},
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: async () => {
          gumCalls += 1;
          order.push("getUserMedia");
          return { getTracks: () => [{ stop() {} }] };
        },
      },
    },
  });

  try {
    const handle1 = await startMicrophoneCapture({
      workletLoadTimeoutMs: 25,
      onChunk: (chunk) => emitted.push(chunk),
    });

    assert.equal(addModuleCalls, 1);
    assert.equal(gumCalls, 1);
    // addModule timed out BEFORE getUserMedia was called so zero leading speech is lost
    assert.deepEqual(order, ["addModule", "getUserMedia"]);
    assert.equal(handle1.getStats().usedFallbackProcessor, true);

    // Emit one small buffer (< 640 samples after 3x resample) and verify stopAndFlush flushes it
    assert.ok(scriptHolder.callback);
    scriptHolder.callback({
      inputBuffer: {
        getChannelData: () => new Float32Array(300).fill(0.25),
      },
    });
    const stats1 = await handle1.stopAndFlush();
    assert.ok(emitted.length >= 1, "expected stopAndFlush to flush pending fallback PCM");
    assert.ok(stats1.totalSamples > 0);
    assert.ok(stats1.peakAmplitude >= 0.24);

    // Second capture skips addModule immediately because worklet stall is cached
    const handle2 = await startMicrophoneCapture({
      workletLoadTimeoutMs: 25,
      onChunk: () => {},
    });
    assert.equal(addModuleCalls, 1, "stalled worklet should not be retried in the same session");
    assert.equal(gumCalls, 2);
    handle2.cancel();
  } finally {
    resetAudioWorkletSupportCache();
    if (origNavigator) {
      Object.defineProperty(globalThis, "navigator", origNavigator);
    } else {
      delete (globalThis as Record<string, unknown>).navigator;
    }
    if (origAudioContext) {
      Object.defineProperty(globalThis, "AudioContext", origAudioContext);
    } else {
      delete (globalThis as Record<string, unknown>).AudioContext;
    }
    if (origAudioWorkletNode) {
      Object.defineProperty(globalThis, "AudioWorkletNode", origAudioWorkletNode);
    } else {
      delete (globalThis as Record<string, unknown>).AudioWorkletNode;
    }
  }
});

test("normalizeEnglishTinyAsrTranscript replaces number-preceded bear and bare with birr", () => {
  // Exact observed TinyASR outputs
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Sold five apples for two hundred bear."),
    "Sold five apples for two hundred birr.",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Bought ten kilos of sugar for 800 bare."),
    "Bought ten kilos of sugar for 800 birr.",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript(
      "Bought ten kilos of sugar for eight hundred bear.",
    ),
    "Bought ten kilos of sugar for eight hundred birr.",
  );

  // Digits: integers, comma-grouped thousands, decimals
  assert.equal(normalizeEnglishTinyAsrTranscript("200 bear"), "200 birr");
  assert.equal(normalizeEnglishTinyAsrTranscript("800 bare"), "800 birr");
  assert.equal(normalizeEnglishTinyAsrTranscript("1,500 bear."), "1,500 birr.");
  assert.equal(
    normalizeEnglishTinyAsrTranscript("1,250.75 bare?"),
    "1,250.75 birr?",
  );
  assert.equal(normalizeEnglishTinyAsrTranscript("25.5 bear!"), "25.5 birr!");
  assert.equal(normalizeEnglishTinyAsrTranscript("0 bear"), "0 birr");

  // English number words across units, teens, tens, hyphenated compounds, and scales
  assert.equal(normalizeEnglishTinyAsrTranscript("zero bear"), "zero birr");
  assert.equal(normalizeEnglishTinyAsrTranscript("one bare"), "one birr");
  assert.equal(normalizeEnglishTinyAsrTranscript("twelve bear."), "twelve birr.");
  assert.equal(normalizeEnglishTinyAsrTranscript("nineteen bare?"), "nineteen birr?");
  assert.equal(normalizeEnglishTinyAsrTranscript("forty bear"), "forty birr");
  assert.equal(normalizeEnglishTinyAsrTranscript("ninety bare"), "ninety birr");
  assert.equal(
    normalizeEnglishTinyAsrTranscript("twenty-five bear,"),
    "twenty-five birr,",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("two hundred and fifty bare."),
    "two hundred and fifty birr.",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("three thousand bear"),
    "three thousand birr",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("one million bare"),
    "one million birr",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("two billion bear"),
    "two billion birr",
  );

  // Multiple replacements and trailing punctuation preserved
  assert.equal(
    normalizeEnglishTinyAsrTranscript(
      "Sold for 200 bear, and bought sugar for 800 bare?",
    ),
    "Sold for 200 birr, and bought sugar for 800 birr?",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("(Paid 500 bear); balance 100 bare!"),
    "(Paid 500 birr); balance 100 birr!",
  );

  // Case-insensitive matching
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Sold apples for 200 BEAR."),
    "Sold apples for 200 birr.",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Bought sugar for Two Hundred Bare."),
    "Bought sugar for Two Hundred birr.",
  );

  // Idempotent on already-normalized or empty text
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Sold five apples for two hundred birr."),
    "Sold five apples for two hundred birr.",
  );
  assert.equal(normalizeEnglishTinyAsrTranscript(""), "");
});

test("normalizeEnglishTinyAsrTranscript replaces singular beer only in price phrases", () => {
  // Positive price phrases
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Sold five apples for 200 beer."),
    "Sold five apples for 200 birr.",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Sold apples for two hundred beer."),
    "Sold apples for two hundred birr.",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript(
      "Bought sugar for two hundred and fifty beer?",
    ),
    "Bought sugar for two hundred and fifty birr?",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Sold coffee for 1,500 beer"),
    "Sold coffee for 1,500 birr",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Sold tea for 25.5 beer"),
    "Sold tea for 25.5 birr",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Sold for twenty-five beer"),
    "Sold for twenty-five birr",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Sold for a hundred beer"),
    "Sold for a hundred birr",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Sold for about 300 beer"),
    "Sold for about 300 birr",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Sold 5 apples at 40 beer each"),
    "Sold 5 apples at 40 birr each",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Inventory worth 1,500 beer."),
    "Inventory worth 1,500 birr.",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Sugar cost 800 beer."),
    "Sugar cost 800 birr.",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Sugar costs 800 beer?"),
    "Sugar costs 800 birr?",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("It cost me 200 beer."),
    "It cost me 200 birr.",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Paid 500 beer for rent."),
    "Paid 500 birr for rent.",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Spent 250 beer on transport"),
    "Spent 250 birr on transport",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Abebe owes me 1,000 beer"),
    "Abebe owes me 1,000 birr",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Charged 150 beer"),
    "Charged 150 birr",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Total of 800 beer"),
    "Total of 800 birr",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("FOR 200 BEER!"),
    "FOR 200 birr!",
  );

  // Beverage item + price phrase in the same sentence: item kept, price normalized
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Bought 2 beer for 200 beer."),
    "Bought 2 beer for 200 birr.",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Sold 5 beers for 500 beer."),
    "Sold 5 beers for 500 birr.",
  );

  // Real beverage items and non-price uses stay untouched
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Sold 5 beers"),
    "Sold 5 beers",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Bought 2 beer"),
    "Bought 2 beer",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Sold 2 beer"),
    "Sold 2 beer",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Paid for a beer"),
    "Paid for a beer",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Looking for 10 beers"),
    "Looking for 10 beers",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Bought a crate of 24 beer"),
    "Bought a crate of 24 beer",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Have 3 beer left"),
    "Have 3 beer left",
  );
});

test("normalizeEnglishTinyAsrTranscript respects whole-word boundaries and preserves non-number phrases", () => {
  // Non-number uses
  assert.equal(normalizeEnglishTinyAsrTranscript("teddy bear"), "teddy bear");
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Sold a teddy bear"),
    "Sold a teddy bear",
  );
  assert.equal(normalizeEnglishTinyAsrTranscript("bare hands"), "bare hands");
  assert.equal(
    normalizeEnglishTinyAsrTranscript("with bare hands"),
    "with bare hands",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("bare minimum"),
    "bare minimum",
  );

  // Whole-word protection on target words (plurals, suffixes, possessives, compounds)
  assert.equal(normalizeEnglishTinyAsrTranscript("200 bears"), "200 bears");
  assert.equal(normalizeEnglishTinyAsrTranscript("200 bearings"), "200 bearings");
  assert.equal(normalizeEnglishTinyAsrTranscript("200 bearded"), "200 bearded");
  assert.equal(normalizeEnglishTinyAsrTranscript("200 barely"), "200 barely");
  assert.equal(normalizeEnglishTinyAsrTranscript("200 barefoot"), "200 barefoot");
  assert.equal(normalizeEnglishTinyAsrTranscript("200 bear's"), "200 bear's");
  assert.equal(
    normalizeEnglishTinyAsrTranscript("200 bear-shaped"),
    "200 bear-shaped",
  );
  assert.equal(normalizeEnglishTinyAsrTranscript("200bear"), "200bear");
  assert.equal(normalizeEnglishTinyAsrTranscript("for 200 beers"), "for 200 beers");
  assert.equal(normalizeEnglishTinyAsrTranscript("for 200 beery"), "for 200 beery");
  assert.equal(
    normalizeEnglishTinyAsrTranscript("for 200 beer-bottles"),
    "for 200 beer-bottles",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("for 200 beer's"),
    "for 200 beer's",
  );

  // Whole-word protection on preceding number words and price cues
  assert.equal(normalizeEnglishTinyAsrTranscript("someone bear"), "someone bear");
  assert.equal(normalizeEnglishTinyAsrTranscript("everyone bare"), "everyone bare");
  assert.equal(normalizeEnglishTinyAsrTranscript("stone bear"), "stone bear");
  assert.equal(normalizeEnglishTinyAsrTranscript("often bare"), "often bare");
  assert.equal(
    normalizeEnglishTinyAsrTranscript("all-in-one bear"),
    "all-in-one bear",
  );
  assert.equal(normalizeEnglishTinyAsrTranscript("model5 bear"), "model5 bear");
  assert.equal(normalizeEnglishTinyAsrTranscript("before 2 beer"), "before 2 beer");
  assert.equal(normalizeEnglishTinyAsrTranscript("what 2 beer"), "what 2 beer");
  assert.equal(normalizeEnglishTinyAsrTranscript("that 2 beer"), "that 2 beer");

  // Do not cross sentence punctuation
  assert.equal(
    normalizeEnglishTinyAsrTranscript("I have 200. Bear with me."),
    "I have 200. Bear with me.",
  );
  assert.equal(
    normalizeEnglishTinyAsrTranscript("Paid for 200. Beer is cold."),
    "Paid for 200. Beer is cold.",
  );
});

test("normalizeTinyAsrTranscript and normalizeTinyAsrTranscriptState apply only to English and leave Amharic untouched", () => {
  assert.equal(
    normalizeTinyAsrTranscript("Sold five apples for two hundred bear.", "en"),
    "Sold five apples for two hundred birr.",
  );
  assert.equal(
    normalizeTinyAsrTranscript("Bought sugar for 800 bare.", "en-US"),
    "Bought sugar for 800 birr.",
  );

  // Amharic transcripts remain completely untouched (both Ge'ez and any mixed tokens)
  assert.equal(
    normalizeTinyAsrTranscript("አምስት ኪሎ ስኳር በአምስት ብር ሸትኩ.", "am"),
    "አምስት ኪሎ ስኳር በአምስት ብር ሸትኩ.",
  );
  assert.equal(
    normalizeTinyAsrTranscript("ዛሬ ስንት ሸትኩ.", "am-ET"),
    "ዛሬ ስንት ሸትኩ.",
  );
  assert.equal(
    normalizeTinyAsrTranscript("Sold for 200 bear and 800 bare and for 50 beer", "am"),
    "Sold for 200 bear and 800 bare and for 50 beer",
  );

  // Streaming state preserves cross-boundary context between committed and provisional words
  const streamingEn = applyTinyAsrEvents(createEmptyTranscriptState(), [
    {
      type: "partial",
      open: [
        { text: "Sold" },
        { text: "five" },
        { text: "apples" },
        { text: "for" },
        { text: "two" },
        { text: "hundred" },
      ],
      tail: [{ text: "bear" }],
    },
  ]);
  const normalizedEn = normalizeTinyAsrTranscriptState(streamingEn, "en");
  assert.equal(normalizedEn.committedText, "Sold five apples for two hundred");
  assert.equal(normalizedEn.provisionalText, "birr");
  assert.equal(normalizedEn.fullText, "Sold five apples for two hundred birr");

  const streamingPriceBeer = applyTinyAsrEvents(createEmptyTranscriptState(), [
    {
      type: "partial",
      open: [{ text: "Bought" }, { text: "sugar" }, { text: "for" }, { text: "200" }],
      tail: [{ text: "beer" }, { text: ".", join: true }],
    },
  ]);
  const normalizedBeer = normalizeTinyAsrTranscriptState(streamingPriceBeer, "en");
  assert.equal(normalizedBeer.committedText, "Bought sugar for 200");
  assert.equal(normalizedBeer.provisionalText, "birr.");
  assert.equal(normalizedBeer.fullText, "Bought sugar for 200 birr.");

  // Amharic streaming state is returned untouched
  const streamingAm = applyTinyAsrEvents(createEmptyTranscriptState(), [
    {
      type: "partial",
      open: [{ text: "በ200" }, { text: "bear" }],
      tail: [{ text: "ሸጥኩ" }],
    },
  ]);
  const normalizedAm = normalizeTinyAsrTranscriptState(streamingAm, "am");
  assert.strictEqual(normalizedAm, streamingAm);
});

test("TinyAsrClient normalizes live and finalized English transcripts while leaving Amharic untouched", async () => {
  const origWorker = Object.getOwnPropertyDescriptor(globalThis, "Worker");

  type WorkerMsg = { type: string; id?: number; events?: unknown[] };
  const workerHolder: { emitEvents: ((events: unknown[]) => void) | null } = {
    emitEvents: null,
  };

  class FakeWorker {
    onmessage: ((ev: { data: WorkerMsg }) => void) | null = null;
    onerror: ((ev: ErrorEvent) => void) | null = null;

    constructor() {
      workerHolder.emitEvents = (events: unknown[]) => {
        this.onmessage?.({ data: { type: "events", events } });
      };
    }

    postMessage(msg: { type: string; id?: number }) {
      queueMicrotask(() => {
        this.onmessage?.({ data: { type: "ok", id: msg.id } });
      });
    }

    terminate() {}
  }

  Object.defineProperty(globalThis, "Worker", {
    configurable: true,
    value: FakeWorker,
  });

  try {
    const client = new TinyAsrClient();

    // English session: live updates and finishSession both normalize misheard birr
    const enLiveStates: Array<{ committed: string; provisional: string; full: string }> =
      [];
    await client.startSession("en", (state) => {
      enLiveStates.push({
        committed: state.committedText,
        provisional: state.provisionalText,
        full: state.fullText,
      });
    });

    assert.ok(workerHolder.emitEvents);
    workerHolder.emitEvents([
      {
        type: "partial",
        open: [{ text: "Sold" }, { text: "apples" }, { text: "for" }, { text: "200" }],
        tail: [{ text: "bear" }],
      },
    ]);
    workerHolder.emitEvents([
      {
        type: "replace",
        words: [
          { text: "Sold" },
          { text: "apples" },
          { text: "for" },
          { text: "200" },
          { text: "beer" },
          { text: ".", join: true },
        ],
      },
    ]);

    assert.deepEqual(enLiveStates, [
      {
        committed: "Sold apples for 200",
        provisional: "birr",
        full: "Sold apples for 200 birr",
      },
      {
        committed: "Sold apples for 200 birr.",
        provisional: "",
        full: "Sold apples for 200 birr.",
      },
    ]);

    const enFinal = await client.finishSession();
    assert.equal(enFinal.fullText, "Sold apples for 200 birr.");

    // Amharic session: live updates and finishSession stay untouched
    const amLiveTexts: string[] = [];
    await client.startSession("am", (state) => {
      amLiveTexts.push(state.fullText);
    });

    workerHolder.emitEvents([
      {
        type: "replace",
        words: [
          { text: "አምስት" },
          { text: "ኪሎ" },
          { text: "ስኳር" },
          { text: "200" },
          { text: "bear" },
          { text: ".", join: true },
        ],
      },
    ]);

    assert.deepEqual(amLiveTexts, ["አምስት ኪሎ ስኳር 200 bear."]);
    const amFinal = await client.finishSession();
    assert.equal(amFinal.fullText, "አምስት ኪሎ ስኳር 200 bear.");

    client.resetWorker();
  } finally {
    if (origWorker) {
      Object.defineProperty(globalThis, "Worker", origWorker);
    } else {
      delete (globalThis as Record<string, unknown>).Worker;
    }
  }
});
