/* global AudioWorkletProcessor, registerProcessor, sampleRate */

/**
 * Resamples native-rate mono microphone input to 16 kHz Float32 PCM chunks
 * (640 samples / 40 ms per transferable message) for TinyASR WASM.
 *
 * Uses a 3-tap moving average anti-alias filter when downsampling by >= 2x
 * followed by linear interpolation, matching TinyASR's reference pipeline.
 */
class TinyAsrPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.phase = 0;
    this.prevRaw = 0;
    this.prevFiltered = 0;
    this.outputBuffer = [];

    this.port.onmessage = (event) => {
      if (event.data && event.data.type === "flush") {
        this.flushRemaining();
      }
    };
  }

  flushRemaining() {
    if (this.outputBuffer.length > 0) {
      const chunk = Float32Array.from(this.outputBuffer);
      this.outputBuffer = [];
      this.port.postMessage(chunk, [chunk.buffer]);
    }
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel || channel.length === 0) {
      return true;
    }

    const r = this.ratio;
    const n = channel.length;
    const filtered = new Float32Array(n);

    for (let j = 0; j < n; j++) {
      const a = j > 0 ? channel[j - 1] : this.prevRaw;
      const b = channel[j];
      const d = j + 1 < n ? channel[j + 1] : channel[j];
      filtered[j] = r >= 2 ? (a + b + d) / 3 : b;
    }

    let t = this.phase;
    while (t < n - 1) {
      const k = Math.floor(t);
      const frac = t - k;
      const a = k < 0 ? this.prevFiltered : filtered[k];
      this.outputBuffer.push(a + (filtered[k + 1] - a) * frac);
      t += r;
    }

    this.phase = t - n;
    this.prevRaw = channel[n - 1];
    this.prevFiltered = filtered[n - 1];

    if (this.outputBuffer.length >= 640) {
      const chunk = Float32Array.from(this.outputBuffer);
      this.outputBuffer = [];
      this.port.postMessage(chunk, [chunk.buffer]);
    }

    return true;
  }
}

registerProcessor("tinyasr-pcm-processor", TinyAsrPcmProcessor);
