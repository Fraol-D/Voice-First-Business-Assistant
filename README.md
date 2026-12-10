# Voice-First Business Assistant

> Run your business by voice.

## Frontend Service

This repository is the **Frontend Service** for the STARK Hackathon 2026 project, Voice-First Business Assistant.

The product is a voice-first business assistant for small-business owners. It is intended to let owners record business activity and query their business state using natural language and voice. Typical activity includes sales, expenses, purchases, inventory changes, and customer debts.

This repository hosts the product landing page, a text-based assistant, and the Voxide voice widget. The widget registers frontend capabilities. Those capabilities call the existing API client (`createEvent` and `queryBusiness`), which talks to the Backend Service over `/api/v1`. The frontend does not contain a voice backend or a business-logic backend, and it does not own business rules or the canonical business state.

### Frontend Responsibilities

The Frontend Service will provide:

- A mobile-first user interface
- Voice interaction and recording UI
- A business dashboard
- Business metrics and visualizations
- Transaction and history views
- Communication with the Backend Service and AI / Voice Service
- A responsive desktop experience

The frontend presents data and interaction states. It does not own business rules or the canonical business state.

## Services

The project is split across three services:

1. **Frontend Service** — this repository. Owns the user interface, the Voxide voice widget and its capability handlers, dashboards, visualizations, transaction/history views, and calls to the Backend Service through the existing API client.
2. **Backend Service** — a separate repository. Owns business data, validation, business logic, calculations, persistence, and the authoritative business state.
3. **AI / Voice Service** — a separate repository for additional language tooling, including later ScholarXIV integration. It is not the Voxide integration used by this MVP. Live voice is the `@voxide/react` widget in this frontend. Voxide's hosted service handles the voice session. Capability handlers only forward structured requests through the existing API client. This repository does not implement that voice service or the business backend.

## Architecture

```text
User
	|
	v
Frontend Service
	Voxide widget and capability handlers
	|
	v
Existing API client
	|
	v
Backend Service
	|
	v
Database
```

The Backend Service is the source of truth for business state, validated records, and deterministic business calculations. The frontend Voxide capabilities interpret a spoken request only far enough to call `createEvent` or `queryBusiness`. They do not calculate or store business state. Voxide's hosted voice session stays outside this repository.

## Repository Links

- **Frontend Service:** this repository
- **Backend Service:** (https://github.com/Al1husse1n/backend-engine)
- **AI / Voice Service:** (https://github.com/biruk-tafese/ai-engine)

## Core Flow

Voice → Validated Business Event → Business State → Analysis → Decision

## Planned Capabilities

- Voice-based business activity capture
- Sales and expense tracking
- Inventory tracking
- Customer receivables
- Business dashboard
- Business visualizations
- Voice-based business queries
- Operational decision support

## Development Workflow

The `main` branch is protected. Work happens on feature branches, and changes are submitted through pull requests. At least one experienced developer reviews each pull request before it is merged.

## Planned Architecture Principle

AI should interpret natural-language input and explain results, but the underlying structured business state and deterministic calculations should remain the source of truth for business numbers.

## Documentation

- [Problem exploration](docs/ideation/01-problem-exploration.md)
- [Research findings](docs/ideation/02-research-findings.md)
- [Existing approaches](docs/ideation/03-existing-approaches.md)
- [Solution hypothesis](docs/ideation/04-solution-hypothesis.md)
- [Product definition](docs/ideation/05-product-definition.md)
- [Architecture](docs/architecture/architecture.md)

## Local Development

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) to view the landing page. The text assistant is at [http://localhost:3000/assistant](http://localhost:3000/assistant).

Copy `.env.example` to `.env.local` and set the backend origin:

```text
NEXT_PUBLIC_API_URL=http://localhost:8000
NEXT_PUBLIC_AI_ENGINE_URL=https://meri-ai-engine.onrender.com
```

Text assistant messages are sent to the configured AI engine's `/interpret`
endpoint before they are routed to the backend query or event APIs. The
frontend only needs the AI engine URL; no LLM provider key is exposed here.

Voice is optional. The widget mounts only when both of these are set: `NEXT_PUBLIC_VOXIDE_PUBLIC_KEY` is a real Voxide publishable key, and `NEXT_PUBLIC_VOXIDE_ENABLED=true`. If either is missing, the widget stays off and the text assistant still works. Do not put a placeholder key in application code.

### Voice fallback (Gemini transcription)

Voxide stays the primary voice provider. The assistant's mic button switches to a push-to-talk fallback when Voxide is disabled, has no key, fails to start (for example a 403, out of credits, or a network error), or errors mid-session. Once Voxide errors, the fallback stays active until the page reloads.

The fallback works like this:

1. Tap the mic to start recording and tap again to stop. Recording stops on its own after 30 seconds. The browser's `MediaRecorder` picks the first supported format from `audio/webm;codecs=opus`, `audio/webm`, `audio/ogg`, and `audio/mp4`. Microphone tracks are released after every recording.
2. The audio is posted as multipart field `audio` (with optional `duration_ms`) to `{NEXT_PUBLIC_AI_ENGINE_URL}/transcribe`. Recordings over 5 MB are rejected before upload; the engine transcribes with Gemini and enforces 5 MB and 60-second limits. The request times out after 30 seconds.
3. The transcript goes through the same submit path as a typed message, so interpret, clarify, and confirm behave exactly as they do for text.

If the transcript is empty, the assistant says it didn't catch that and focuses the text input. If permission is denied, no microphone is found, the browser has no `MediaRecorder` or `getUserMedia`, or transcription fails, the assistant shows a clear message and focuses the text input so you can type instead. The fallback needs no extra environment variable; it only uses `NEXT_PUBLIC_AI_ENGINE_URL`. When that variable is also missing, no mic button is shown.

The logic lives in `src/lib/voice/` (decision logic, media helpers, transcribe client, recorder hook), `src/components/voice/fallback-voice-button.tsx`, and `src/components/voxide/assistant-voice-control.tsx`. Run `npm test` to run its unit tests.

Do not hardcode the backend URL or a Voxide key in application code. Restart `npm run dev` after changing environment variables.

To build and lint locally:

```bash
npm run build
npm run lint
```

## Status

Built during the STARK Official Hackathon 2026.
