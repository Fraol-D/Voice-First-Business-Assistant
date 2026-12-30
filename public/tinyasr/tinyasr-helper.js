/**
 * Helper thread worker for multi-threaded TinyASR WASM (`tinyasr-mt.wasm`).
 * Only spawned when `self.crossOriginIsolated` and `SharedArrayBuffer` are
 * available. Runs parallel_for tasks coordinated via Atomics on shared memory.
 */
self.onmessage = (event) => {
  const w = event.data;
  const exportsObj = new WebAssembly.Instance(w.mod, {
    env: {
      memory: w.memory,
      now: () => performance.now() / 1000,
      parallel_for: () => {
        throw new Error("nested parallel_for is not supported");
      },
    },
  }).exports;

  exportsObj.__stack_pointer.value = w.top;
  exportsObj.__wasm_init_tls(w.tls);
  self.postMessage("up");

  const ctl = w.ctl;
  const runTask = exportsObj[w.name + "_web_task"];
  let seen = 0;

  for (;;) {
    for (let k = 0; Atomics.load(ctl, 0) === seen; k++) {
      if (k > w.spin) {
        Atomics.wait(ctl, 0, seen);
      }
    }
    seen = Atomics.load(ctl, 0);
    const n = ctl[1];
    const task = ctl[4];
    const ctx = ctl[5];
    for (;;) {
      const i = Atomics.add(ctl, 2, 1);
      if (i >= n) break;
      runTask(task, ctx, i);
    }
    Atomics.add(ctl, 3, 1);
    Atomics.notify(ctl, 3);
  }
};
