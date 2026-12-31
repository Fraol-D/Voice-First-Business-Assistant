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
  ▼  English-only deterministic normalization (src/lib/voice/tinyasr/normalize.ts)
     (normalizes misheard "birr" for live preview & #chat-input; Amharic untouched)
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
  - `normalize.ts` — deterministic English post-transcription normalizer for misheard `"birr"` (English-only; Amharic and manually typed text untouched)
  - `cache.ts` — Cache API + IndexedDB persistent model storage, streaming download with byte progress, gzip decompression
  - `audio.ts` — 16 kHz PCM resampler, `AudioWorklet` + `ScriptProcessorNode` capture, silent-mic recovery
  - `client.ts` — managed worker client, language switching, session streaming, worker crash recovery, and transcript normalization on live/finalized output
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

## Verified E2E Results & Limitations

Verified end-to-end in real Chromium via Playwright against the production Next.js build (`next build` + `next start`) using real 16 kHz mono PCM WAV spoken audio fixtures (`--use-fake-device-for-media-stream`, `--use-file-for-fake-audio-capture=<wav>%noloop`) through the real TinyASR WASM engine and Meri `/assistant` UI.

### Root Cause & Fix for `requesting -> recording` Hang
- **Root cause:** In Chromium environments where the AudioWorklet thread/module loader stalls (observed in both headless and headed Chromium on Windows, for both `/tinyasr/pcm-worklet.js` HTTP URLs and `blob:` URLs, even though `fetch('/tinyasr/pcm-worklet.js')` returned HTTP 200), `AudioContext.audioWorklet.addModule()` returned a Promise that never resolved or rejected. Because `openAudioGraph()` previously awaited `addModule()` without a timeout after opening `getUserMedia()`, `startMicrophoneCapture()` hung indefinitely and left the UI stuck in `"requesting"`.
- **Fix (`src/lib/voice/tinyasr/audio.ts`, `src/lib/voice/tinyasr/client.ts`):**
  1. Probe `audioWorklet.addModule()` **before** calling `getUserMedia()` with a 1,500 ms timeout (`WORKLET_LOAD_TIMEOUT_MS`), so falling back never drops leading speech from the microphone stream.
  2. When `addModule()` times out, close the stalled `AudioContext`, open a clean `AudioContext`, remember the stalled-worklet state for the session (`audioWorkletKnownStalled`) so subsequent captures incur 0 ms fallback delay, and capture via `ScriptProcessorNode` (resampling native 48 kHz to 16 kHz mono PCM and flushing trailing samples on `stopAndFlush()`).
  3. Guard `AudioContext.resume()` with a 1,500 ms timeout so virtual audio environments cannot hang startup.
  4. Cache `/tinyasr/tinyasr-worker.js` and `/tinyasr/pcm-worklet.js` in persistent browser storage (`Cache API` / `IndexedDB`) alongside `tinyasr.wasm`, `silero_vad.onnx.gz`, and the language models, booting the worker from a local `blob:` URL when cached so reloaded/cold-tab offline sessions require zero network fetches.

### Verbatim Speech Recognition Results (Real TinyASR WASM — Raw Model Output)

The table below preserves the **raw verbatim output emitted by the TinyASR WASM model** before Meri's English post-transcription normalization step.

| Clip | Locale | Trigger | Cache State | Prep Time | Finalize Time | Spoken Input (Expected) | Raw Model Output (Verbatim) |
| :--- | :--- | :--- | :--- | ---: | ---: | :--- | :--- |
| `en_1_apples.wav` (4.59s) | `en` | Mic button | Cold download (VAD + EN) | 26,762 ms | 2,712 ms | `Sold five apples for two hundred birr` | `Sold five apples for two hundred bear.` |
| `en_2_sugar.wav` (5.02s) | `en` | Mic button | Cached | 3,496 ms | 3,521 ms | `Bought ten kilos of sugar for eight hundred birr` | `Bought ten kilos of sugar for 800 bare.` |
| `en_3_today.wav` (3.90s) | `en` | Mic button | Cached | 3,498 ms | 3,070 ms | `How much did I sell today` | `How much did I sell today?` |
| `en_2_sugar.wav` (5.02s) | `en` | Hero `VoiceOrb` | Cached | 3,584 ms | 2,200 ms | `Bought ten kilos of sugar for eight hundred birr` | `Bought ten kilos of sugar for eight hundred bear.` |
| `am_1_sugar.wav` (4.74s) | `am` | Mic button | Cold download (AM) | 28,884 ms | 3,179 ms | `አምስት ኪሎ ስኳር በአምስት መቶ ብር ሸጥኩ` | `አምስት ኪሎ ስኳር በአምስት ብር ሸትኩ.` |
| `am_2_today.wav` (3.51s) | `am` | Mic button | Cached | 3,880 ms | 3,365 ms | `ዛሬ ስንት ሸጥኩ` | `ዛሬ ስንት ሸትኩ.` |

### Deterministic English Post-Transcription Normalization (`birr`)
- Because the general English model (`en-ru-uk.tzf.gz`) frequently emits `"bear"`, `"bare"`, or `"beer"` for `"birr"`, `TinyAsrClient` applies a deterministic client-side normalizer (`src/lib/voice/tinyasr/normalize.ts`) **only when the active TinyASR locale is English**, on both live preview updates and finalized transcripts (covering both the composer mic button and the hero `VoiceOrb`):
  - Replaces whole-word `bear` / `bare` (case-insensitive, preserving trailing punctuation) with `birr` when immediately preceded by digits (`200`, `800`, `1,500`, `25.5`) or English number words (`two hundred`, `twenty-five`, etc.).
  - Replaces singular whole-word `beer` with `birr` **only** inside explicit price phrases (`for <number>`, `at <number>`, `worth <number>`, `cost(s) <number>`, `paid <number>`, etc.), leaving beverage quantities such as `"Sold 5 beers"` or `"Bought 2 beer"` unchanged.
  - Leaves non-number uses (`"teddy bear"`, `"bare hands"`), Amharic transcripts, and text typed manually into `#chat-input` untouched.
- Normalized `#chat-input` text for the raw English clips above:
  - `Sold five apples for two hundred bear.` → `Sold five apples for two hundred birr.`
  - `Bought ten kilos of sugar for 800 bare.` → `Bought ten kilos of sugar for 800 birr.`
  - `Bought ten kilos of sugar for eight hundred bear.` → `Bought ten kilos of sugar for eight hundred birr.`
  - Amharic transcripts (`am_1_sugar.wav`, `am_2_today.wav`) are passed through untouched.

*Notes:*
- Hero `VoiceOrb` (`#voice-orb-container button`) triggered real TinyASR capture, transitioned `aria-label` to `"Stop speaking"` during recording, and populated `#chat-input` with the finalized transcript on stop.
- Cached `prep_ms` (~3.5–4.4 s on a fresh browser context) includes loading the cached ~35 MB compressed model from Cache API, native `DecompressionStream` gunzip, WASM model load (~750 ms), and the one-time 1.5 s `audioWorklet.addModule()` fallback probe on that context.

### Privacy & Network Audit
- **Cold English run (`en_1_apples.wav`):** Fetched only `silero_vad.onnx.gz` and `en-ru-uk.tzf.gz` from Hugging Face (`https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/...` → CDN redirect) plus local `/tinyasr/tinyasr.wasm`, `/tinyasr/tinyasr-worker.js`, and `/tinyasr/pcm-worklet.js`.
- **Cold Amharic run (`am_1_sugar.wav`):** Fetched only `am.tzf.gz` from Hugging Face (0 runtime asset requests).
- **Zero audio uploads across all runs:** Even with `NEXT_PUBLIC_AI_ENGINE_URL` configured, **0 requests** were sent to `/transcribe`, **0 `POST`/`PUT`/`PATCH` requests** occurred during recording or transcription, and **0 bytes of audio** left the browser. (The only unrelated background request observed during tests was Meri's periodic `GET http://localhost:8000/api/v1/health` status check.)

### Persistent Caching & Offline Verification
- **Reload with persistent profile (`en_1_apples.wav`):** `0` model network requests and `0` `/tinyasr/*` runtime network requests after `page.reload()`; verbatim output `Sold five apples for two hundred bear.` (prep 4,354 ms, finalize 1,463 ms).
- **Cold-tab offline transcription (`context.set_offline(True)`, `navigator.onLine === false`):**
  - English (`en_3_today.wav`): Transcribed offline with `0` network requests (`blob:` local worker only) → `How much did I sell today?` (prep 4,360 ms, finalize 2,790 ms).
  - Amharic (`am_2_today.wav`): Transcribed offline with `0` network requests (`blob:` local worker only) → `ዛሬ ስንት ሸትኩ.` (prep 4,282 ms, finalize 5,759 ms).
- **Offline with cleared cache (`caches` + `IndexedDB` cleared):** Immediately entered `"error"` state with actionable localized `offline_model_missing` message, keeping `#chat-input` usable:
  - EN: `You're offline and the English voice model isn't cached yet. Connect once to download it, or type your message.`
  - AM: `ኢንተርኔት የለም እና የአማርኛ ድምፅ ሞዴል ገና አልተቀመጠም። አንድ ጊዜ በኢንተርኔት ያውርዱት ወይም መልእክትዎን ይጻፉ።`

### Error States (Microphone Permission Denied)
- Verified in full Chromium (`channel="chromium"`) with CDP `Browser.setPermission("denied")` (`navigator.permissions.query({ name: "microphone" }).state === "denied"`, real `NotAllowedError`):
  - EN: `Microphone access was blocked. Allow it in your browser settings, or type your message.` (`#chat-input` remained usable).
  - AM: `የማይክሮፎን ፈቃድ ታግዷል። በአሳሽዎ ቅንብሮች ውስጥ ይፍቀዱ ወይም መልእክትዎን ይጻፉ።` (`#chat-input` remained usable).
- In Playwright's `chromium_headless_shell` without fake-UI permission grant, Chromium rejects `getUserMedia` with `NotSupportedError`, which maps cleanly to the localized unsupported-browser guidance while keeping `#chat-input` usable.

### Command Pipeline & Plain-Text Regression
- Tested against a production build with `NEXT_PUBLIC_AI_ENGINE_URL=http://127.0.0.1:8001` and `/interpret` **stubbed** via Playwright `page.route("**/interpret", ...)` (no live backend or AI engine running locally).
- **Voice → `#chat-input` → `#send-button` → `/interpret`:** Real voice recording (`en_1_apples.wav`) populated `#chat-input` with `Sold five apples for two hundred bear.`; clicking `#send-button` posted `{"text": "Sold five apples for two hundred bear.", "language": "en"}` to `/interpret` and opened Meri's sale confirmation dialog (`Did you sell 5 apples for 200 ETB total?`).
- **Plain-text regression:** Typing `How much did I sell today?` and clicking `#send-button` posted `{"text": "How much did I sell today?", "language": "en"}` to `/interpret` and rendered the response card in `#assistant-feed` normally.

### Honest Limitations
- **Ethiopian domain vocabulary in English (`birr`):** The raw English model (`en-ru-uk.tzf.gz`) consistently mishears `"birr"` as `"bear"` or `"bare"` (or `"beer"` in price phrases) and occasionally varies between spoken words (`eight hundred`) and digits (`800`). Meri's deterministic English normalizer (`src/lib/voice/tinyasr/normalize.ts`) corrects number-preceded `"bear"`/`"bare"` and price-phrase `"beer"` to `"birr"` before display, though users should still review/edit `#chat-input` before tapping Send for other domain words or number formatting.
- **Amharic accuracy & number sensitivity:** The Amharic model (`am.tzf.gz`) captured core intent in Ge'ez script, but dropped `"መቶ"` ("hundred") in `am_1_sugar.wav` (`በአምስት መቶ ብር` → `በአምስት ብር`, a critical 500 vs 5 discrepancy), softened ejective `ጥ` to `ት` (`ሸጥኩ` → `ሸትኩ`), and emitted ASCII `.` instead of `።`. Reviewing numbers in `#chat-input` before submitting is essential for financial records.
- **Offline scope:** On-device STT works 100% offline once a language's model + runtime are cached, and the page must already be loaded (Meri does not yet precache the Next.js app shell with a full offline Service Worker). Submitting interpreted commands to `/interpret` and `/api/v1/events` still requires network connectivity.
- **First-use download & permission check timing:** First voice activation per language downloads ~35–39 MB over HTTPS (~26–29 s on test connection). Because models are ensured before requesting microphone access, a first-time user who already blocked microphone permissions will wait for the model fetch before seeing the permission error.
- **Device, RAM & WASM constraints:** Requires ~200–350 MB peak RAM during gzip decompression and WASM inference, ~35–72 MB browser cache storage (1–2 languages), and WebAssembly SIMD128 + `DecompressionStream("gzip")`. Low-RAM budget Android devices or older iOS WebViews may experience slower finalization (~2–6 s single-threaded) or memory pressure.
- **Browser & audio-stack requirements:** Uses single-threaded `tinyasr.wasm` by default because global COOP/COEP headers are not enabled (so `tinyasr-mt.wasm` multi-threading is inactive). Where `AudioWorklet.addModule()` stalls, capture automatically falls back to the deprecated `ScriptProcessorNode` (with a one-time 1.5 s probe delay per session). Single voice commands remain capped at 30 seconds.

---

## License & Attribution

- TinyASR runtime & models: **Apache License 2.0** (`dkaraush/tinyasr`, `TelegramMessenger/TinyASR`). See `public/tinyasr/NOTICE`.
- Silero VAD (`silero_vad.onnx.gz`): **MIT License** (`snakers4/silero-vad`).
