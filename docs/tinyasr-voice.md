# On-Device Voice Recognition (TinyASR WebAssembly)

Meri uses **Telegram TinyASR** compiled to WebAssembly (`tinyasr.wasm`) to run English and Amharic speech-to-text **100% locally in the user's browser**. Recognized text is placed into Meri's existing composer (`#chat-input`) so users can verify or edit numbers and item names before submitting into Meri's standard `/interpret` → `/api/v1/events` & `/api/v1/query` pipeline.

---

## Architecture

```
Microphone (getUserMedia, raw audio preferred w/ 2s silent-mic auto-recovery)
  │
  ▼
AudioContext (device native sample rate)
  ├── Primary:  AudioWorkletNode (public/tinyasr/pcm-worklet.js)
  └── Fallback: ScriptProcessorNode (src/lib/voice/tinyasr/audio.ts)
  │  Resamples to 16 kHz mono Float32 PCM (640-sample / 40 ms chunks)
  ▼  Transferable ArrayBuffer (zero-copy postMessage)
Dedicated Web Worker (public/tinyasr/tinyasr-worker.js)
  ├── Loads vendored /tinyasr/tinyasr.wasm (single-threaded SIMD128 default)
  │   (auto-upgrades to /tinyasr/tinyasr-mt.wasm if crossOriginIsolated + SharedArrayBuffer)
  ├── Loads decompressed Silero VAD + active language model into WASM memory
  ├── Streams tinyasr_session_push() → live partial / committed transcript updates
  └── On Stop → flushes worklet + tinyasr_session_finish() → finalized transcript
  │
  ▼
AssistantWorkspace (#chat-input review/edit → Send → submitText → /interpret)
```

### Key Files
- **Static WASM & Workers (`public/tinyasr/`):**
  - `tinyasr.wasm` (~865 KB raw / ~304 KB compressed) — vendored single-threaded runtime
  - `tinyasr-mt.wasm` (~918 KB raw) — optional multi-threaded runtime (requires COOP/COEP)
  - `tinyasr-worker.js` — dedicated Web Worker managing WASM lifecycle and streaming sessions
  - `tinyasr-helper.js` — helper thread worker for optional multi-threaded mode
  - `pcm-worklet.js` — `AudioWorkletProcessor` resampling device audio to 16 kHz mono PCM
  - `NOTICE` — Apache-2.0 attribution and upstream provenance
- **TypeScript Client & Hook (`src/lib/voice/tinyasr/`):**
  - `models.ts` — locale-to-model manifest, URL resolution, feature detection, event/word formatting
  - `cache.ts` — Cache API + IndexedDB persistent model storage, streaming download with byte progress, gzip decompression
  - `audio.ts` — 16 kHz PCM resampler, `AudioWorklet` + `ScriptProcessorNode` capture, silent-mic recovery
  - `client.ts` — managed worker client, language switching, session streaming, worker crash recovery
  - `use-tinyasr-voice.ts` — React state machine (`idle`, `downloading`, `loading`, `requesting`, `recording`, `transcribing`, `error`)
- **UI & Routing:**
  - `src/components/voice/tinyasr-voice-button.tsx` — mic button + progress/live transcript/error popover
  - `src/components/voxide/assistant-voice-control.tsx` — provider resolution (`voxide` → `tinyasr` → `gemini_fallback` → `unavailable`)
  - `src/components/assistant/assistant-workspace.tsx` — composer draft review/send bar & hero `VoiceOrb` integration

---

## Models & On-Demand Offline Caching

Large model weights are **not committed to git**. They are downloaded on demand the first time a user activates voice in a given language, then cached persistently in the browser:

| Locale | Model File | TinyASR `lang` Code | Compressed Size |
| :--- | :--- | :--- | :--- |
| English (`en`) | `en-ru-uk.tzf.gz` | `en` | ~33.4 MB |
| Amharic (`am`) | `am.tzf.gz` | `am` | ~36.7 MB |
| Shared VAD | `silero_vad.onnx.gz` | — | ~1.9 MB |

- **Download Source:** `https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models` (with automatic failover to `https://dkaraush.github.io/tinyasr/models`, or custom mirror via `NEXT_PUBLIC_TINYASR_MODEL_BASE_URL`).
- **Persistent Cache:** Stored compressed (`.gz`) in the browser's **Cache API** (`meri-tinyasr-models-v1`) with **IndexedDB** (`meri-tinyasr-cache`) fallback when Cache API is unavailable. Aborted or partial downloads are never written to cache.
- **Offline Operation:** Once the WASM binary, Silero VAD, and the active language model are cached, speech recognition runs **100% offline with zero network downloads**. (Submitting the recognized command to Meri's backend/AI engine still requires connectivity.)
- **Language Switching:** Switching Meri's UI language (`EN` ↔ `አማ`) automatically selects the matching TinyASR model. Models loaded during a session stay warm in WASM memory for instant switching.

---

## Privacy Guarantees

- **Zero audio leaves the device:** Raw microphone audio is captured, resampled, processed by Silero VAD, and transcribed entirely inside the local browser tab's Web Worker.
- **No `/transcribe` uploads:** When TinyASR is active, no audio blobs are sent to Meri's backend, AI engine, or any third-party cloud speech API.
- **Separation of STT and business logic:** TinyASR only converts speech to text. The user sees the recognized transcript in `#chat-input` and explicitly sends it through Meri's existing text command pipeline.

---

## Device, Browser & Resource Requirements

- **Required Browser APIs:** `WebAssembly` (with SIMD128), `Worker`, `DecompressionStream("gzip")`, `AudioContext`, and `navigator.mediaDevices.getUserMedia` (Chromium 80+, Safari 16.4+, Firefox 113+, modern Android/iOS browsers).
- **Audio Capture Fallback:** Uses `AudioWorkletNode` when available, falling back cleanly to `ScriptProcessorNode` in older WebViews.
- **Unsupported Browsers:** Automatically falls back to Meri's existing `gemini_fallback` if `NEXT_PUBLIC_AI_ENGINE_URL` is configured, or guides the user to type.
- **Memory & Storage:**
  - Storage: ~35 MB for one language (EN or AM + VAD), ~72 MB if both EN and AM are cached.
  - RAM: ~200–350 MB peak during model decompression and WASM inference (single-threaded default requires no COOP/COEP headers).
- **Threading:** Runs single-threaded (`tinyasr.wasm`) by default to avoid breaking Supabase OAuth popups or third-party resources with global COOP/COEP headers. Automatically upgrades to `tinyasr-mt.wasm` if the deployment enables `crossOriginIsolated` + `SharedArrayBuffer`.

---

## Configuration

| Environment Variable | Default | Description |
| :--- | :--- | :--- |
| `NEXT_PUBLIC_TINYASR_ENABLED` | `true` | Set to `"false"` to disable TinyASR and fall back to Gemini `/transcribe` (when Voxide is disabled). |
| `NEXT_PUBLIC_TINYASR_MODEL_BASE_URL` | Hugging Face (`TelegramMessenger/TinyASR`) | Optional self-hosted base URL serving `silero_vad.onnx.gz`, `en-ru-uk.tzf.gz`, and `am.tzf.gz`. |
| `NEXT_PUBLIC_VOXIDE_ENABLED` | `false` | If `"true"` with a valid `NEXT_PUBLIC_VOXIDE_PUBLIC_KEY`, Voxide remains primary and falls back to TinyASR on error/usage limit. |

---

## Verified Accuracy & Limitations

*To be populated in Step 3 with real end-to-end Playwright Chromium speech recognition results (English & Amharic audio fixtures, model caching verification, offline transcription check, and observed WER/latency).*

### Known Practical Limitations
- **First-use download:** First voice tap per language downloads ~35–39 MB over HTTPS; subsequent uses and offline sessions require 0 downloads.
- **30-second capture guard:** Single voice commands are capped at 30 seconds to keep mobile memory usage predictable.
- **Noisy environments & proper nouns:** Background shop noise or uncommon customer/item names may need quick edits in `#chat-input` before pressing Send.
- **COOP/COEP:** Multi-threaded WASM (`tinyasr-mt.wasm`) is inactive unless the host sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`.

---

## License & Attribution

- TinyASR runtime & models: **Apache License 2.0** (`dkaraush/tinyasr`, `TelegramMessenger/TinyASR`). See `public/tinyasr/NOTICE`.
- Silero VAD (`silero_vad.onnx.gz`): **MIT License** (`snakers4/silero-vad`).
