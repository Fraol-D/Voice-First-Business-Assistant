import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { MAX_AUDIO_BYTES, measureRecordingDurationMs } from "./media";
import { transcribeAudio } from "./transcribe";

function makeAudioBlob(
  content = "fake-audio-bytes",
  type = "audio/webm;codecs=opus",
): Blob {
  return new Blob([content], { type });
}

test("transcribeAudio posts multipart FormData to /transcribe and returns trimmed text", async () => {
  const previousUrl = process.env.NEXT_PUBLIC_AI_ENGINE_URL;
  process.env.NEXT_PUBLIC_AI_ENGINE_URL = "https://ai.example.com/";
  const originalFetch = globalThis.fetch;

  let capturedUrl: string | null = null;
  let capturedMethod: string | undefined;
  let capturedBody: FormData | null = null;

  globalThis.fetch = async (input, init) => {
    capturedUrl = typeof input === "string" ? input : input.toString();
    capturedMethod = init?.method;
    capturedBody = init?.body instanceof FormData ? init.body : null;
    return new Response(
      JSON.stringify({ text: "  I sold 3 shirts for 900 birr  " }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  try {
    const result = await transcribeAudio(makeAudioBlob(), {
      durationMs: 4250,
      mimeType: "audio/webm;codecs=opus",
    });

    assert.equal(capturedUrl, "https://ai.example.com/transcribe");
    assert.equal(capturedMethod, "POST");
    assert.ok(capturedBody !== null, "request body should be FormData");

    const form = capturedBody as FormData;
    const audioField = form.get("audio");
    assert.ok(audioField instanceof File, "audio field should be a File/Blob with filename");
    assert.equal(audioField.name, "recording.webm");
    assert.equal(form.get("duration_ms"), "4250");

    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.text, "I sold 3 shirts for 900 birr");
      assert.equal(result.status, 200);
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (previousUrl === undefined) {
      delete process.env.NEXT_PUBLIC_AI_ENGINE_URL;
    } else {
      process.env.NEXT_PUBLIC_AI_ENGINE_URL = previousUrl;
    }
  }
});

test("transcribeAudio maps 503 transcription_unavailable to typed error", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: "transcription_unavailable" }), {
      status: 503,
    });

  try {
    const result = await transcribeAudio(makeAudioBlob(), {
      baseUrl: "https://ai.example.com",
    });

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error, "transcription_unavailable");
      assert.equal(result.status, 503);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("transcribeAudio maps 413 audio_too_large to typed error", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: "audio_too_large" }), {
      status: 413,
    });

  try {
    const result = await transcribeAudio(makeAudioBlob(), {
      baseUrl: "https://ai.example.com",
    });

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error, "audio_too_large");
      assert.equal(result.status, 413);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("transcribeAudio maps 400 invalid_audio to typed error", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: "invalid_audio" }), {
      status: 400,
    });

  try {
    const result = await transcribeAudio(makeAudioBlob(), {
      baseUrl: "https://ai.example.com",
    });

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error, "invalid_audio");
      assert.equal(result.status, 400);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("transcribeAudio maps network failure to typed network error", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed");
  };

  try {
    const result = await transcribeAudio(makeAudioBlob(), {
      baseUrl: "https://ai.example.com",
    });

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error, "network");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("transcribeAudio aborts and returns timeout error when request exceeds timeoutMs", async () => {
  const originalFetch = globalThis.fetch;
  let aborted = false;

  globalThis.fetch = async (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        aborted = true;
        reject(new DOMException("Aborted", "AbortError"));
      });
    });

  try {
    const result = await transcribeAudio(makeAudioBlob(), {
      baseUrl: "https://ai.example.com",
      timeoutMs: 25,
    });

    assert.equal(aborted, true);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error, "timeout");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("transcribeAudio returns empty_transcript when server returns blank text", async () => {
  const originalFetch = globalThis.fetch;

  for (const payload of [{ text: "" }, { text: "   \n\t  " }, {}]) {
    globalThis.fetch = async () =>
      new Response(JSON.stringify(payload), { status: 200 });

    try {
      const result = await transcribeAudio(makeAudioBlob(), {
        baseUrl: "https://ai.example.com",
      });

      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.error, "empty_transcript");
        assert.equal(result.status, 200);
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});

test("transcribeAudio returns config error when NEXT_PUBLIC_AI_ENGINE_URL is missing", async () => {
  const previousUrl = process.env.NEXT_PUBLIC_AI_ENGINE_URL;
  delete process.env.NEXT_PUBLIC_AI_ENGINE_URL;
  const originalFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = async () => {
    fetchCalled = true;
    return new Response(JSON.stringify({ text: "hello" }), { status: 200 });
  };

  try {
    const result = await transcribeAudio(makeAudioBlob());
    assert.equal(fetchCalled, false);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error, "config");
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (previousUrl !== undefined) {
      process.env.NEXT_PUBLIC_AI_ENGINE_URL = previousUrl;
    }
  }
});

test("transcribeAudio rejects blobs exceeding 5 MB before calling fetch", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = async () => {
    fetchCalled = true;
    return new Response(JSON.stringify({ text: "hello" }), { status: 200 });
  };

  try {
    const oversized = new Blob([new Uint8Array(MAX_AUDIO_BYTES + 1)], {
      type: "audio/webm",
    });
    const result = await transcribeAudio(oversized, {
      baseUrl: "https://ai.example.com",
    });

    assert.equal(fetchCalled, false);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error, "audio_too_large");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("transcribeAudio omits duration_ms when not provided and rejects empty audio blobs before fetch", async () => {
  const originalFetch = globalThis.fetch;
  let capturedBody: FormData | null = null;
  let fetchCalls = 0;

  globalThis.fetch = async (_input, init) => {
    fetchCalls += 1;
    capturedBody = init?.body instanceof FormData ? init.body : null;
    return new Response(JSON.stringify({ text: "sold two shirts" }), {
      status: 200,
    });
  };

  try {
    const emptyResult = await transcribeAudio(new Blob([], { type: "audio/webm" }), {
      baseUrl: "https://ai.example.com",
    });
    assert.equal(fetchCalls, 0);
    assert.equal(emptyResult.ok, false);
    if (!emptyResult.ok) {
      assert.equal(emptyResult.error, "invalid_audio");
    }

    const okResult = await transcribeAudio(makeAudioBlob(), {
      baseUrl: "https://ai.example.com",
    });
    assert.equal(fetchCalls, 1);
    assert.equal(okResult.ok, true);
    assert.ok(capturedBody !== null);
    assert.equal((capturedBody as FormData).get("duration_ms"), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("transcribeAudio maps non-JSON 503 and unexpected 500 responses cleanly", async () => {
  const originalFetch = globalThis.fetch;

  try {
    globalThis.fetch = async () => new Response("Service Unavailable", { status: 503 });
    const unavailable = await transcribeAudio(makeAudioBlob(), {
      baseUrl: "https://ai.example.com",
    });
    assert.equal(unavailable.ok, false);
    if (!unavailable.ok) {
      assert.equal(unavailable.error, "transcription_unavailable");
      assert.equal(unavailable.status, 503);
    }

    globalThis.fetch = async () => new Response("Internal Server Error", { status: 500 });
    const unknown = await transcribeAudio(makeAudioBlob(), {
      baseUrl: "https://ai.example.com",
    });
    assert.equal(unknown.ok, false);
    if (!unknown.ok) {
      assert.equal(unknown.error, "unknown");
      assert.equal(unknown.status, 500);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("transcribeAudio omits duration_ms when zero, negative, non-finite, or rounding to 0, and sends rounded positive integers", async () => {
  const originalFetch = globalThis.fetch;
  const capturedDurations: Array<FormDataEntryValue | null> = [];

  globalThis.fetch = async (_input, init) => {
    const form = init?.body instanceof FormData ? init.body : null;
    capturedDurations.push(form?.get("duration_ms") ?? null);
    return new Response(JSON.stringify({ text: "hello" }), { status: 200 });
  };

  try {
    for (const durationMs of [0, -100, Number.NaN, Number.POSITIVE_INFINITY, 0.4]) {
      const res = await transcribeAudio(makeAudioBlob(), {
        baseUrl: "https://ai.example.com",
        durationMs,
      });
      assert.equal(res.ok, true);
    }

    for (const durationMs of [0.6, 1, 1499.6]) {
      const res = await transcribeAudio(makeAudioBlob(), {
        baseUrl: "https://ai.example.com",
        durationMs,
      });
      assert.equal(res.ok, true);
    }

    assert.deepEqual(capturedDurations, [
      null,
      null,
      null,
      null,
      null,
      "1",
      "1",
      "1500",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("transcribeAudio maps 503 provider_busy and 429 to provider_busy with server message and retryAfterSeconds", async () => {
  const originalFetch = globalThis.fetch;

  try {
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          error: "provider_busy",
          message: "Meri is busy right now. Please try again in a minute.",
          retry_after_seconds: 60,
        }),
        { status: 503 },
      );

    const busy503 = await transcribeAudio(makeAudioBlob(), {
      baseUrl: "https://ai.example.com",
    });

    assert.equal(busy503.ok, false);
    if (!busy503.ok) {
      assert.equal(busy503.error, "provider_busy");
      assert.equal(
        busy503.message,
        "Meri is busy right now. Please try again in a minute.",
      );
      assert.equal(busy503.retryAfterSeconds, 60);
      assert.equal(busy503.status, 503);
    }

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ detail: "Too Many Requests" }), {
        status: 429,
        headers: { "Retry-After": "25" },
      });

    const busy429 = await transcribeAudio(makeAudioBlob(), {
      baseUrl: "https://ai.example.com",
    });

    assert.equal(busy429.ok, false);
    if (!busy429.ok) {
      assert.equal(busy429.error, "provider_busy");
      assert.equal(
        busy429.message,
        "Meri is busy right now. Please try again in a minute.",
      );
      assert.equal(busy429.retryAfterSeconds, 25);
      assert.equal(busy429.status, 429);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("measureRecordingDurationMs measures positive monotonic duration and use-voice-recorder starts timer before recorder.start()", () => {
  assert.equal(measureRecordingDurationMs(null, 1000), 0);
  assert.equal(measureRecordingDurationMs(1000, 1000), 0);
  assert.equal(measureRecordingDurationMs(1000, 950), 0);
  assert.equal(measureRecordingDurationMs(1000, 1000.2), 1);
  assert.equal(measureRecordingDurationMs(1000, 2450.6), 1451);

  const recorderSource = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "use-voice-recorder.ts"),
    "utf8",
  );
  const setStartIdx = recorderSource.indexOf("startedAtRef.current = monotonicNow();");
  const startCallIdx = recorderSource.indexOf("recorder.start();");
  assert.ok(setStartIdx > 0 && startCallIdx > setStartIdx, "startedAtRef must be set with monotonicNow() before recorder.start()");
  assert.match(recorderSource, /measureRecordingDurationMs\(\s*startedAtRef\.current/);
  assert.match(recorderSource, /durationMs:\s*audio\.durationMs > 0 \? audio\.durationMs : undefined/);
});
