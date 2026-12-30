/**
 * Dedicated Web Worker hosting TinyASR WebAssembly (`tinyasr.wasm` single-thread
 * by default, or `tinyasr-mt.wasm` when crossOriginIsolated + SharedArrayBuffer
 * are enabled).
 *
 * All audio processing and speech recognition happens 100% on-device inside this
 * worker — no audio is ever sent over the network.
 */

const BEAM = 1; // Greedy full-context pass (official web default; ~20% faster in WASM)
const SPIN = 2000;

let wasmExports = null;
let wasmMemory = null;
let helperWorkers = [];
let helperCount = 0;
let ctl = null;
let runTask = null;

let vadBytes = null;
const loadedModels = Object.create(null); // file -> tinyasr_models pointer
let activeModelPtr = 0;
let activeSessionPtr = 0;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function memBytes() {
  return new Uint8Array(wasmMemory.buffer);
}

function readCString(ptr) {
  if (!ptr) return null;
  const bytes = memBytes();
  let end = ptr;
  while (bytes[end]) {
    end++;
  }
  return textDecoder.decode(bytes.slice(ptr, end));
}

function allocBytes(bytes) {
  const ptr = wasmExports.tinyasr_alloc(bytes.length);
  memBytes().set(bytes, ptr);
  return [ptr, bytes.length];
}

function allocCString(text) {
  return allocBytes(textEncoder.encode(text + "\0"));
}

function freeRegion(region) {
  wasmExports.tinyasr_dealloc(region[0], region[1]);
}

function withPcm(samples, fn) {
  const byteLength = samples.length * 4;
  const ptr = wasmExports.tinyasr_alloc(byteLength);
  new Float32Array(wasmMemory.buffer, ptr, samples.length).set(samples);
  try {
    return fn(ptr);
  } finally {
    wasmExports.tinyasr_dealloc(ptr, byteLength);
  }
}

function parallelFor(n, task, ctx) {
  ctl[1] = n;
  ctl[4] = task;
  ctl[5] = ctx;
  Atomics.store(ctl, 2, 0);
  Atomics.store(ctl, 3, 0);
  Atomics.add(ctl, 0, 1);
  Atomics.notify(ctl, 0);

  for (;;) {
    const i = Atomics.add(ctl, 2, 1);
    if (i >= n) break;
    runTask(task, ctx, i);
  }

  for (let k = 0, done; (done = Atomics.load(ctl, 3)) < helperCount; k++) {
    if (k > SPIN) {
      Atomics.wait(ctl, 3, done, 1);
    }
  }
}

function terminateHelpers() {
  for (const w of helperWorkers) {
    try {
      w.terminate();
    } catch {
      // ignore termination errors
    }
  }
  helperWorkers = [];
  helperCount = 0;
  ctl = null;
  runTask = null;
}

async function instantiateWasm(msg) {
  const now = () => performance.now() / 1000;

  if (
    msg.mt &&
    msg.threads > 1 &&
    self.crossOriginIsolated &&
    typeof SharedArrayBuffer === "function" &&
    msg.helperUrl
  ) {
    const spawned = [];
    let timeoutId = null;
    try {
      wasmMemory = new WebAssembly.Memory({
        initial: 1024,
        maximum: 16384,
        shared: true,
      });
      ctl = new Int32Array(new SharedArrayBuffer(64));
      const mod = new WebAssembly.Module(msg.mt);
      const ex = new WebAssembly.Instance(mod, {
        env: { memory: wasmMemory, now, parallel_for: parallelFor },
      }).exports;

      runTask = ex.tinyasr_web_task;
      if (!runTask) {
        throw new Error("tinyasr-mt.wasm is missing tinyasr_web_task export");
      }

      const STACK = 1 << 20;
      const alloc = ex.tinyasr_alloc;

      await new Promise((resolve, reject) => {
        let up = 0;
        timeoutId = setTimeout(
          () => reject(new Error("TinyASR helper thread startup timed out")),
          10000,
        );

        for (let k = 1; k < msg.threads; k++) {
          const w = new Worker(msg.helperUrl);
          spawned.push(w);
          w.onerror = (e) => {
            if (e && typeof e.preventDefault === "function") e.preventDefault();
            reject(new Error("TinyASR helper worker failed to start"));
          };
          w.onmessageerror = () => {
            reject(new Error("TinyASR helper worker message error"));
          };
          w.onmessage = () => {
            if (++up === msg.threads - 1) {
              resolve();
            }
          };
          w.postMessage({
            mod,
            name: "tinyasr",
            memory: wasmMemory,
            ctl,
            top: alloc(STACK) + STACK,
            tls: alloc(ex.__tls_size.value),
            spin: SPIN,
          });
        }
      });

      helperWorkers = spawned;
      helperCount = spawned.length;
      for (const w of helperWorkers) {
        w.onerror = null;
        w.onmessageerror = null;
        w.onmessage = null;
      }
      return ex;
    } catch {
      for (const w of spawned) {
        try {
          w.terminate();
        } catch {
          // ignore
        }
      }
      terminateHelpers();
    } finally {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
    }
  }

  const ex = new WebAssembly.Instance(new WebAssembly.Module(msg.wasm), {
    env: { now },
  }).exports;
  wasmMemory = ex.memory;
  return ex;
}

function loadModelIntoWasm(file, arrayBuffer) {
  if (loadedModels[file]) {
    return true;
  }
  if (!wasmExports || !vadBytes) {
    throw new Error("TinyASR engine is not initialized");
  }

  const modelRegion = allocBytes(new Uint8Array(arrayBuffer));
  const vadRegion = allocBytes(vadBytes);
  const errPtr = wasmExports.tinyasr_alloc(256);
  memBytes()[errPtr] = 0;

  let modelPtr = 0;
  let errText = null;
  try {
    modelPtr = wasmExports.tinyasr_load(
      modelRegion[0],
      modelRegion[1],
      vadRegion[0],
      vadRegion[1],
      errPtr,
      256,
    );
    errText = readCString(errPtr);
  } finally {
    freeRegion(modelRegion);
    freeRegion(vadRegion);
    wasmExports.tinyasr_dealloc(errPtr, 256);
  }

  if (!modelPtr) {
    throw new Error(errText || "Could not load model " + file);
  }

  if (helperCount > 0 && typeof wasmExports.tinyasr_set_parallel_for === "function") {
    wasmExports.tinyasr_set_parallel_for(
      modelPtr,
      wasmExports.tinyasr_web_parallel_for(),
      0,
      helperCount + 1,
    );
  }

  loadedModels[file] = modelPtr;
  return false;
}

function createSession(modelPtr, lang) {
  const langRegion = allocCString(lang || "");
  const errPtr = wasmExports.tinyasr_alloc(512);
  memBytes()[errPtr] = 0;

  let sessionPtr = 0;
  let errText = null;
  try {
    sessionPtr = wasmExports.tinyasr_session_new(
      modelPtr,
      langRegion[0],
      wasmExports.tinyasr_clock(),
      BEAM,
      0,
      errPtr,
      512,
    );
    errText = readCString(errPtr);
  } finally {
    freeRegion(langRegion);
    wasmExports.tinyasr_dealloc(errPtr, 512);
  }

  if (!sessionPtr) {
    throw new Error(errText || "Could not start TinyASR recognition session");
  }
  return sessionPtr;
}

function parseEventsJson(ptr) {
  const raw = readCString(ptr);
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [];
}

function freeSessionSilently() {
  if (!activeSessionPtr || !wasmExports) return;
  try {
    wasmExports.tinyasr_session_free(activeSessionPtr);
  } finally {
    activeSessionPtr = 0;
  }
}

function finishActiveSession() {
  if (!activeSessionPtr || !wasmExports) return [];
  const ptr = activeSessionPtr;
  activeSessionPtr = 0;
  try {
    const events = parseEventsJson(wasmExports.tinyasr_session_finish(ptr));
    return events;
  } finally {
    wasmExports.tinyasr_session_free(ptr);
  }
}

self.onmessage = async (event) => {
  const msg = event.data;
  const reqId = msg && msg.id !== undefined ? msg.id : null;

  try {
    if (msg.type === "init") {
      vadBytes = new Uint8Array(msg.vad);
      wasmExports = await instantiateWasm(msg);
      self.postMessage({
        type: "ready",
        id: reqId,
        threads: helperCount + 1,
      });
    } else if (msg.type === "loadModel") {
      const t0 = performance.now();
      const alreadyLoaded = loadModelIntoWasm(msg.file, msg.buf);
      self.postMessage({
        type: "modelLoaded",
        id: reqId,
        file: msg.file,
        cachedInWasm: alreadyLoaded,
        ms: Math.round(performance.now() - t0),
      });
    } else if (msg.type === "start") {
      freeSessionSilently();
      const modelPtr = loadedModels[msg.file];
      if (!modelPtr) {
        throw new Error("Model not loaded: " + msg.file);
      }
      activeModelPtr = modelPtr;
      activeSessionPtr = createSession(activeModelPtr, msg.lang);
      self.postMessage({
        type: "started",
        id: reqId,
        file: msg.file,
        lang: msg.lang,
      });
    } else if (msg.type === "audio") {
      if (!activeSessionPtr || !msg.pcm || msg.pcm.length === 0) {
        return;
      }
      const events = withPcm(msg.pcm, (pcmPtr) =>
        parseEventsJson(
          wasmExports.tinyasr_session_push(activeSessionPtr, pcmPtr, msg.pcm.length),
        ),
      );
      if (events.length > 0) {
        self.postMessage({ type: "events", events });
      }
    } else if (msg.type === "stop") {
      const events = finishActiveSession();
      if (events.length > 0) {
        self.postMessage({ type: "events", events });
      }
      self.postMessage({ type: "stopped", id: reqId });
    } else if (msg.type === "cancel") {
      freeSessionSilently();
      self.postMessage({ type: "cancelled", id: reqId });
    } else if (msg.type === "dispose") {
      freeSessionSilently();
      terminateHelpers();
      self.postMessage({ type: "disposed", id: reqId });
    }
  } catch (err) {
    self.postMessage({
      type: "error",
      id: reqId,
      message: err && err.message ? String(err.message) : String(err),
    });
  }
};
