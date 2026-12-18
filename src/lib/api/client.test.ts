import assert from "node:assert/strict";
import test from "node:test";
import {
  CREATE_EVENT_TIMEOUT_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  bulkDeleteEvents,
  createEvent,
  deleteEvent,
  generateIdempotencyKey,
  getEvent,
  listEvents,
  queryBusiness,
  healthCheck,
  getAuthHeaders,
  getDashboardSummary,
  interpretText,
  isInsufficientStockFailure,
  request,
  updateEvent,
} from "./client";
import type { SupabaseClient } from "@supabase/supabase-js";

// Mock environment variables for testing
process.env.NEXT_PUBLIC_API_URL = "https://api.example.com";
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";

test("getAuthHeaders returns empty object in non-browser environment when no client is passed", async () => {
  const headers = await getAuthHeaders();
  assert.deepEqual(headers, {});
});

test("createEvent rejects unauthenticated request without calling fetch", async () => {
  let fetchCalled = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalled = true;
    return new Response(JSON.stringify({ success: true }), { status: 200 });
  };

  try {
    const result = await createEvent({
      business_id: "business_123",
      language: "en",
      event_type: "sale",
      data: { item: "shirt", quantity: 1, amount: 100 },
    });

    assert.equal(fetchCalled, false, "fetch should not be called when unauthenticated");
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 401);
      assert.equal(result.code, "UNAUTHORIZED");
      assert.match(result.message, /Authentication required/i);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("queryBusiness rejects unauthenticated request without calling fetch", async () => {
  let fetchCalled = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalled = true;
    return new Response(JSON.stringify({ success: true }), { status: 200 });
  };

  try {
    const result = await queryBusiness({
      business_id: "business_123",
      language: "en",
      query: "How much did I sell today?",
    });

    assert.equal(fetchCalled, false, "fetch should not be called when unauthenticated");
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 401);
      assert.equal(result.code, "UNAUTHORIZED");
      assert.match(result.message, /Authentication required/i);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("createEvent attaches Authorization header when provided explicitly", async () => {
  let capturedHeaders: Headers | null = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_input, init) => {
    capturedHeaders = new Headers(init?.headers);
    return new Response(
      JSON.stringify({
        success: true,
        event: { id: "ev-1", event_type: "sale", data: {} },
        message: "Sale recorded successfully",
      }),
      { status: 200 },
    );
  };

  try {
    const result = await createEvent(
      {
        business_id: "business_123",
        language: "en",
        event_type: "sale",
        data: { item: "shirt", quantity: 1, amount: 100 },
      },
      { Authorization: "Bearer valid-jwt-token" },
    );

    assert.equal(result.ok, true);
    assert.ok(capturedHeaders !== null, "fetch should be called");
    const headers = capturedHeaders as Headers;
    assert.equal(headers.get("Authorization"), "Bearer valid-jwt-token");
    assert.notEqual(headers.get("Authorization"), "Bearer undefined");
    assert.equal(headers.get("Content-Type"), "application/json");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("queryBusiness attaches Authorization header when provided explicitly", async () => {
  let capturedHeaders: Headers | null = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_input, init) => {
    capturedHeaders = new Headers(init?.headers);
    return new Response(
      JSON.stringify({
        success: true,
        query_type: "metrics",
        result: { total: 500 },
        message: "Here are your metrics",
      }),
      { status: 200 },
    );
  };

  try {
    const result = await queryBusiness(
      {
        business_id: "business_123",
        language: "en",
        query: "What are my total sales?",
      },
      { Authorization: "Bearer valid-jwt-token" },
    );

    assert.equal(result.ok, true);
    assert.ok(capturedHeaders !== null, "fetch should be called");
    const headers = capturedHeaders as Headers;
    assert.equal(headers.get("Authorization"), "Bearer valid-jwt-token");
    assert.notEqual(headers.get("Authorization"), "Bearer undefined");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("healthCheck succeeds without requiring Authorization header", async () => {
  let capturedHeaders: Headers | null = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_input, init) => {
    capturedHeaders = new Headers(init?.headers);
    return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
  };

  try {
    const result = await healthCheck();
    assert.equal(result.ok, true);
    assert.ok(capturedHeaders !== null);
    const headers = capturedHeaders as Headers;
    assert.equal(headers.has("Authorization"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("backend 401 error response with FastAPI detail is correctly parsed", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    return new Response(
      JSON.stringify({ detail: "Authorization header is required." }),
      { status: 401 },
    );
  };

  try {
    const result = await queryBusiness(
      {
        business_id: "business_123",
        language: "en",
        query: "Test query",
      },
      { Authorization: "Bearer rejected-or-expired-token" },
    );

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 401);
      assert.equal(result.code, "UNAUTHORIZED");
      assert.equal(result.message, "Authorization header is required.");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("getAuthHeaders extracts valid session token from SupabaseClient", async () => {
  const mockClient = {
    auth: {
      getSession: async () => ({
        data: {
          session: {
            access_token: "mock-supabase-access-token-12345",
          },
        },
      }),
    },
  } as unknown as SupabaseClient;

  const authHeaders = await getAuthHeaders(mockClient);
  assert.deepEqual(authHeaders, {
    Authorization: "Bearer mock-supabase-access-token-12345",
  });
});

test("getAuthHeaders safely ignores missing or invalid session tokens", async () => {
  const cases = [
    null,
    { access_token: undefined },
    { access_token: "" },
    { access_token: "   " },
    { access_token: "undefined" },
    { access_token: "null" },
  ];

  for (const sessionData of cases) {
    const mockClient = {
      auth: {
        getSession: async () => ({
          data: {
            session: sessionData,
          },
        }),
      },
    } as unknown as SupabaseClient;

    const authHeaders = await getAuthHeaders(mockClient);
    assert.deepEqual(authHeaders, {}, `Expected empty headers for ${JSON.stringify(sessionData)}`);
  }
});

test("getDashboardSummary rejects unauthenticated request without calling fetch", async () => {
  let fetchCalled = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalled = true;
    return new Response(JSON.stringify({}), { status: 200 });
  };

  try {
    const result = await getDashboardSummary();
    assert.equal(fetchCalled, false, "fetch should not be called when unauthenticated");
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 401);
      assert.equal(result.code, "UNAUTHORIZED");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("getDashboardSummary attaches Authorization header and parses dashboard response", async () => {
  let capturedHeaders: Headers | null = null;
  const originalFetch = globalThis.fetch;
  const mockDashboard = {
    sales_today: { amount: 1500, currency: "ETB", count: 3 },
    expenses_today: { amount: 450, currency: "ETB", count: 2 },
    customer_debt: {
      total: 800,
      currency: "ETB",
      customers: [{ customer: "Abebe", amount: 800, currency: "ETB" }],
    },
    inventory: {
      total_items: 12,
      low_stock_count: 1,
      items: [{ item: "hat", quantity: 2, unit: "pcs" }],
    },
    recent_activity: [
      {
        id: "evt_1",
        type: "sale",
        description: "Sale: 1 hat",
        amount: 250,
        currency: "ETB",
        timestamp: "2026-10-08T18:00:00Z",
      },
    ],
  };

  globalThis.fetch = async (_input, init) => {
    capturedHeaders = new Headers(init?.headers);
    return new Response(JSON.stringify(mockDashboard), { status: 200 });
  };

  try {
    const result = await getDashboardSummary({ Authorization: "Bearer test-jwt-token" });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.data.sales_today.amount, 1500);
      assert.equal(result.data.inventory.total_items, 12);
      assert.equal(result.data.recent_activity.length, 1);
    }
    assert.ok(capturedHeaders !== null);
    const headers = capturedHeaders as Headers;
    assert.equal(headers.get("Authorization"), "Bearer test-jwt-token");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("request normalizes duplicate slashes and trailing slashes", async () => {
  let requestedUrl: string | null = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    requestedUrl = typeof input === "string" ? input : (input as Request).url;
    return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
  };

  try {
    await request({
      path: "//api/v1/dashboard/",
      requiresAuth: false,
    });
    assert.equal(requestedUrl, "https://api.example.com/api/v1/dashboard");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("interpretText posts only text and language and accepts an event without a date", async () => {
  const previous = process.env.NEXT_PUBLIC_AI_ENGINE_URL;
  process.env.NEXT_PUBLIC_AI_ENGINE_URL = "https://ai.example.com";
  const originalFetch = globalThis.fetch;
  let requestedUrl: string | null = null;
  let requestBody: string | null = null;

  globalThis.fetch = async (input, init) => {
    requestedUrl = typeof input === "string" ? input : input.toString();
    requestBody = typeof init?.body === "string" ? init.body : null;
    return new Response(
      JSON.stringify({
        type: "create_event",
        event_type: "sale",
        data: {
          item: "shoes",
          quantity: 30,
          amount: 90000,
          currency: "ETB",
        },
      }),
      { status: 200 },
    );
  };

  try {
    const result = await interpretText("I sold 30 shoes today.", "en");
    assert.equal(requestedUrl, "https://ai.example.com/interpret");
    assert.deepEqual(JSON.parse(requestBody ?? "{}"), {
      text: "I sold 30 shoes today.",
      language: "en",
    });
    assert.equal(result.ok, true);
    if (result.ok && result.data.type === "create_event") {
      assert.equal("date" in result.data.data, false);
      assert.equal(result.data.data.amount, 90000);
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (previous === undefined) {
      delete process.env.NEXT_PUBLIC_AI_ENGINE_URL;
    } else {
      process.env.NEXT_PUBLIC_AI_ENGINE_URL = previous;
    }
  }
});

test("interpretText accepts the engine clarification shape", async () => {
  const previous = process.env.NEXT_PUBLIC_AI_ENGINE_URL;
  process.env.NEXT_PUBLIC_AI_ENGINE_URL = "https://ai.example.com";
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        type: "clarification",
        question: "How much was the sale?",
        missing_fields: ["amount"],
      }),
      { status: 200 },
    );

  try {
    const result = await interpretText("I sold 30 shoes today.", "en");
    assert.equal(result.ok, true);
    if (result.ok && result.data.type === "clarification") {
      assert.deepEqual(result.data, {
        type: "clarification",
        question: "How much was the sale?",
        missing_fields: ["amount"],
      });
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (previous === undefined) {
      delete process.env.NEXT_PUBLIC_AI_ENGINE_URL;
    } else {
      process.env.NEXT_PUBLIC_AI_ENGINE_URL = previous;
    }
  }
});

test("interpretText accepts clarification options and posts structured context when provided", async () => {
  const previous = process.env.NEXT_PUBLIC_AI_ENGINE_URL;
  process.env.NEXT_PUBLIC_AI_ENGINE_URL = "https://ai.example.com";
  const originalFetch = globalThis.fetch;
  let requestBody: string | null = null;

  globalThis.fetch = async (_input, init) => {
    requestBody = typeof init?.body === "string" ? init.body : null;
    return new Response(
      JSON.stringify({
        type: "clarification",
        question: "Is 3000 birr the total for all 30 shoes, or 3000 birr per shoe?",
        missing_fields: ["amount_scope"],
        options: ["Total", "Each"],
      }),
      { status: 200 },
    );
  };

  const context = {
    original_text: "I sold 30 shoes for 3000 birr.",
    previous_result: {
      type: "clarification" as const,
      missing_fields: ["amount_scope"],
      question: "Is 3000 birr the total for all 30 shoes, or 3000 birr per shoe?",
    },
  };

  try {
    const result = await interpretText("Okay, per shoe", "en", context);
    assert.deepEqual(JSON.parse(requestBody ?? "{}"), {
      text: "Okay, per shoe",
      language: "en",
      context,
    });
    assert.equal(result.ok, true);
    if (result.ok && result.data.type === "clarification") {
      assert.deepEqual(result.data.options, ["Total", "Each"]);
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (previous === undefined) {
      delete process.env.NEXT_PUBLIC_AI_ENGINE_URL;
    } else {
      process.env.NEXT_PUBLIC_AI_ENGINE_URL = previous;
    }
  }
});

test("interpretText does not reject a create_event whose date is null", async () => {
  const previous = process.env.NEXT_PUBLIC_AI_ENGINE_URL;
  process.env.NEXT_PUBLIC_AI_ENGINE_URL = "https://ai.example.com";
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        type: "create_event",
        event_type: "sale",
        data: {
          item: "shoes",
          quantity: 30,
          amount: 90000,
          currency: "ETB",
          date: null,
        },
      }),
      { status: 200 },
    );

  try {
    const result = await interpretText("I sold 30 shoes today.", "en");
    assert.equal(result.ok, true);
    if (result.ok && result.data.type === "create_event") {
      assert.equal(result.data.data.date, null);
      assert.equal(result.data.data.amount, 90000);
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (previous === undefined) {
      delete process.env.NEXT_PUBLIC_AI_ENGINE_URL;
    } else {
      process.env.NEXT_PUBLIC_AI_ENGINE_URL = previous;
    }
  }
});

test("request returns NOT_FOUND code on 404 response", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    return new Response(JSON.stringify({ detail: "Not Found" }), { status: 404 });
  };

  try {
    const result = await request({
      path: "/api/v1/nonexistent",
      requiresAuth: false,
    });
    assert.equal("ok" in result, false);
    if (!("ok" in result)) {
      assert.equal(result.response.status, 404);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("interpretText preserves reply_kind 'info' and ignores null or unknown reply_kind values safely", async () => {
  const previous = process.env.NEXT_PUBLIC_AI_ENGINE_URL;
  process.env.NEXT_PUBLIC_AI_ENGINE_URL = "https://ai.example.com";
  const originalFetch = globalThis.fetch;

  try {
    // reply_kind: "info" with options: null
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          type: "clarification",
          question: "Hi! I'm Meri, your business assistant.",
          missing_fields: ["intent"],
          options: null,
          reply_kind: "info",
        }),
        { status: 200 },
      );

    const infoResult = await interpretText("Hi, how are you?", "en");
    assert.equal(infoResult.ok, true);
    if (infoResult.ok && infoResult.data.type === "clarification") {
      assert.deepEqual(infoResult.data, {
        type: "clarification",
        question: "Hi! I'm Meri, your business assistant.",
        missing_fields: ["intent"],
        reply_kind: "info",
      });
    }

    // reply_kind: null and unknown values are ignored safely without rejecting
    for (const rawReplyKind of [null, "unknown_future_kind", 123]) {
      globalThis.fetch = async () =>
        new Response(
          JSON.stringify({
            type: "clarification",
            question: "How much was the sale?",
            missing_fields: ["amount"],
            reply_kind: rawReplyKind,
          }),
          { status: 200 },
        );

      const res = await interpretText("I sold 3 shoes.", "en");
      assert.equal(res.ok, true, `Expected ok for reply_kind=${JSON.stringify(rawReplyKind)}`);
      if (res.ok && res.data.type === "clarification") {
        assert.equal("reply_kind" in res.data, false);
        assert.deepEqual(res.data, {
          type: "clarification",
          question: "How much was the sale?",
          missing_fields: ["amount"],
        });
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (previous === undefined) {
      delete process.env.NEXT_PUBLIC_AI_ENGINE_URL;
    } else {
      process.env.NEXT_PUBLIC_AI_ENGINE_URL = previous;
    }
  }
});

test("ApiFailure clarification paths preserve reply_kind 'info' and ignore unknown values safely", async () => {
  const originalFetch = globalThis.fetch;

  try {
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          success: false,
          status: "needs_clarification",
          message: "Profit calculation is not supported yet.",
          missing_fields: ["intent"],
          reply_kind: "info",
        }),
        { status: 200 },
      );

    const infoFailure = await queryBusiness(
      {
        business_id: "business_123",
        language: "en",
        query: "What is my profit?",
      },
      { Authorization: "Bearer valid-jwt-token" },
    );

    assert.equal(infoFailure.ok, false);
    if (!infoFailure.ok) {
      assert.equal(infoFailure.kind, "clarification");
      assert.equal(infoFailure.reply_kind, "info");
      assert.deepEqual(infoFailure.missing_fields, ["intent"]);
    }

    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          success: false,
          status: "needs_clarification",
          message: "How much was the sale?",
          missing_fields: ["amount"],
          reply_kind: "unexpected",
        }),
        { status: 200 },
      );

    const unknownFailure = await queryBusiness(
      {
        business_id: "business_123",
        language: "en",
        query: "Sold shoes",
      },
      { Authorization: "Bearer valid-jwt-token" },
    );

    assert.equal(unknownFailure.ok, false);
    if (!unknownFailure.ok) {
      assert.equal(unknownFailure.kind, "clarification");
      assert.equal("reply_kind" in unknownFailure, false);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("createEvent maps request timeout to a retry-able TIMEOUT failure without auto-retrying POST", async () => {
  assert.ok(Number.isFinite(DEFAULT_REQUEST_TIMEOUT_MS) && DEFAULT_REQUEST_TIMEOUT_MS > 0);
  assert.ok(Number.isFinite(CREATE_EVENT_TIMEOUT_MS) && CREATE_EVENT_TIMEOUT_MS > 0);

  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_input, init) => {
    fetchCalls += 1;
    return await new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        reject(err);
        return;
      }
      signal?.addEventListener(
        "abort",
        () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        },
        { once: true },
      );
    });
  };

  try {
    const result = await createEvent(
      {
        business_id: "business_123",
        language: "en",
        event_type: "sale",
        data: { item: "shoes", quantity: 3, amount: 9600, currency: "ETB" },
      },
      { Authorization: "Bearer valid-jwt-token" },
      { timeoutMs: 25 },
    );

    assert.equal(fetchCalls, 1, "POST without Idempotency-Key must not auto-retry");
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.kind, "network");
      assert.equal(result.code, "TIMEOUT");
      assert.match(result.message, /timed out/i);
      assert.match(result.message, /try again/i);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("request maps request timeout to TIMEOUT and respects external AbortSignal without retrying", async () => {
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_input, init) => {
    fetchCalls += 1;
    return await new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        reject(err);
        return;
      }
      signal?.addEventListener(
        "abort",
        () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        },
        { once: true },
      );
    });
  };

  try {
    const timedOut = await request({
      path: "/api/v1/health",
      method: "GET",
      requiresAuth: false,
      timeoutMs: 20,
    });
    assert.equal("ok" in timedOut, true);
    if ("ok" in timedOut) {
      assert.equal(timedOut.ok, false);
      assert.equal(timedOut.kind, "network");
      assert.equal(timedOut.code, "TIMEOUT");
      assert.match(timedOut.message, /timed out/i);
    }

    const externalController = new AbortController();
    externalController.abort();
    const externallyAborted = await createEvent(
      {
        business_id: "business_123",
        language: "en",
        event_type: "sale",
        data: { item: "shoes", quantity: 1, amount: 3200, currency: "ETB" },
      },
      { Authorization: "Bearer valid-jwt-token" },
      { timeoutMs: 5_000, signal: externalController.signal },
    );
    assert.equal(externallyAborted.ok, false);
    if (!externallyAborted.ok) {
      assert.equal(externallyAborted.kind, "network");
      assert.notEqual(externallyAborted.code, "TIMEOUT");
    }
    assert.equal(fetchCalls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("createEvent returns ok only after committed 2xx response with event and rejects server or malformed failures", async () => {
  const originalFetch = globalThis.fetch;
  const samplePayload = {
    business_id: "business_123",
    language: "en",
    event_type: "sale" as const,
    data: { item: "sandals", quantity: 4, amount: 2000, currency: "ETB" },
  };
  const authHeaders = { Authorization: "Bearer valid-jwt-token" };

  try {
    // 201 Created with committed event -> ok: true
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          success: true,
          event: { id: "ev-201", event_type: "sale", data: samplePayload.data },
          message: "Sale recorded.",
        }),
        { status: 201 },
      );

    const created = await createEvent(samplePayload, authHeaders);
    assert.equal(created.ok, true);
    if (created.ok) {
      assert.equal(created.status, 201);
      assert.equal(created.data.event.id, "ev-201");
    }

    // 500 server error -> ok: false (never claims saved)
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({ message: "Database commit failed." }),
        { status: 500 },
      );

    const serverError = await createEvent(samplePayload, authHeaders);
    assert.equal(serverError.ok, false);
    if (!serverError.ok) {
      assert.equal(serverError.status, 500);
      assert.equal(serverError.message, "Database commit failed.");
    }

    // 200 with success: false -> ok: false
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({ success: false, message: "Could not save event." }),
        { status: 200 },
      );

    const logicalFailure = await createEvent(samplePayload, authHeaders);
    assert.equal(logicalFailure.ok, false);

    // 201 missing committed event record -> ok: false
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({ success: true, message: "Saved?" }),
        { status: 201 },
      );

    const missingEvent = await createEvent(samplePayload, authHeaders);
    assert.equal(missingEvent.ok, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("createEvent sends Idempotency-Key header, reuses same key on retry after timeout, and uses a fresh key for a new event", async () => {
  const originalFetch = globalThis.fetch;
  const capturedKeys: Array<string | null> = [];
  let attempt = 0;

  globalThis.fetch = async (_input, init) => {
    attempt += 1;
    const headers = new Headers(init?.headers);
    capturedKeys.push(headers.get("Idempotency-Key"));

    if (attempt === 1) {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          },
          { once: true },
        );
      });
    }

    return new Response(
      JSON.stringify({
        success: true,
        event: { id: `ev-${attempt}`, event_type: "purchase", data: {} },
        message: "Purchase recorded.",
      }),
      { status: 201 },
    );
  };

  try {
    const firstEventKey = generateIdempotencyKey();
    const payloadA = {
      business_id: "business_123",
      language: "en",
      event_type: "purchase" as const,
      data: { item: "Shoes", quantity: 34, amount: 153000, currency: "ETB" },
    };
    const authHeaders = { Authorization: "Bearer valid-jwt-token" };

    // Attempt 1 times out
    const timedOut = await createEvent(payloadA, authHeaders, {
      timeoutMs: 20,
      idempotencyKey: firstEventKey,
    });
    assert.equal(timedOut.ok, false);

    // Retry reuses exact same key
    const retried = await createEvent(payloadA, authHeaders, {
      timeoutMs: 5_000,
      idempotencyKey: firstEventKey,
    });
    assert.equal(retried.ok, true);

    // A brand-new event gets a distinct key
    const secondEventKey = generateIdempotencyKey();
    assert.notEqual(secondEventKey, firstEventKey);
    const second = await createEvent(
      {
        ...payloadA,
        event_type: "sale",
        data: { item: "Shoes", quantity: 5, amount: 30000, currency: "ETB" },
      },
      authHeaders,
      { idempotencyKey: secondEventKey },
    );
    assert.equal(second.ok, true);

    assert.deepEqual(capturedKeys, [
      firstEventKey,
      firstEventKey,
      secondEventKey,
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("createEvent maps HTTP 409 idempotency conflict to a clear non-clarification error", async () => {
  const originalFetch = globalThis.fetch;
  const authHeaders = { Authorization: "Bearer valid-jwt-token" };
  const payload = {
    business_id: "business_123",
    language: "en",
    event_type: "sale" as const,
    data: { item: "Shoes", quantity: 5, amount: 30000, currency: "ETB" },
  };

  try {
    // 409 with empty body gets clear fallback message and IDEMPOTENCY_CONFLICT code
    globalThis.fetch = async () => new Response(JSON.stringify({}), { status: 409 });
    const emptyConflict = await createEvent(payload, authHeaders, {
      idempotencyKey: "key-conflict-1",
    });
    assert.equal(emptyConflict.ok, false);
    if (!emptyConflict.ok) {
      assert.equal(emptyConflict.status, 409);
      assert.equal(emptyConflict.kind, "error");
      assert.equal(emptyConflict.code, "IDEMPOTENCY_CONFLICT");
      assert.match(emptyConflict.message, /conflict/i);
    }

    // 409 with backend detail preserves backend detail
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({ detail: "Idempotency-Key already used with a different payload." }),
        { status: 409 },
      );
    const detailConflict = await createEvent(payload, authHeaders, {
      idempotencyKey: "key-conflict-2",
    });
    assert.equal(detailConflict.ok, false);
    if (!detailConflict.ok) {
      assert.equal(detailConflict.status, 409);
      assert.equal(detailConflict.kind, "error");
      assert.equal(detailConflict.code, "IDEMPOTENCY_CONFLICT");
      assert.match(detailConflict.message, /different payload/i);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("generateIdempotencyKey falls back safely when crypto.randomUUID is unavailable", () => {
  const originalCrypto = globalThis.crypto;
  try {
    Object.defineProperty(globalThis, "crypto", {
      value: undefined,
      configurable: true,
    });
    const k1 = generateIdempotencyKey();
    const k2 = generateIdempotencyKey();
    assert.ok(k1.length >= 16);
    assert.ok(k2.length >= 16);
    assert.notEqual(k1, k2);
  } finally {
    Object.defineProperty(globalThis, "crypto", {
      value: originalCrypto,
      configurable: true,
    });
  }
});

test("interpretText sends known_items and recent_items on fresh messages and omits empty arrays", async () => {
  const previous = process.env.NEXT_PUBLIC_AI_ENGINE_URL;
  process.env.NEXT_PUBLIC_AI_ENGINE_URL = "https://ai.example.com";
  const originalFetch = globalThis.fetch;
  const capturedBodies: Array<Record<string, unknown>> = [];

  globalThis.fetch = async (_input, init) => {
    capturedBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return new Response(
      JSON.stringify({
        type: "clarification",
        question: "Which item did you sell: Shoes or Socks?",
        missing_fields: ["item"],
        options: ["Shoes", "Socks"],
      }),
      { status: 200 },
    );
  };

  try {
    const res1 = await interpretText("I sold 5 pair each 6,000 birr", "en", {
      known_items: ["Shoes", "shoes", "Socks", "  "],
      recent_items: ["Shoes"],
    });
    assert.equal(res1.ok, true);
    assert.deepEqual(capturedBodies[0], {
      text: "I sold 5 pair each 6,000 birr",
      language: "en",
      context: {
        known_items: ["Shoes", "Socks"],
        recent_items: ["Shoes"],
      },
    });

    // Empty arrays are omitted and empty context object is omitted altogether
    const res2 = await interpretText("Hello", "en", {
      known_items: [],
      recent_items: [],
    });
    assert.equal(res2.ok, true);
    assert.deepEqual(capturedBodies[1], {
      text: "Hello",
      language: "en",
    });

    // known_items_total is forwarded even when known_items is empty/omitted
    const res3 = await interpretText("Hello", "en", {
      known_items: [],
      known_items_total: 42,
      recent_items: ["Shoes"],
    });
    assert.equal(res3.ok, true);
    assert.deepEqual(capturedBodies[2], {
      text: "Hello",
      language: "en",
      context: {
        known_items_total: 42,
        recent_items: ["Shoes"],
      },
    });
  } finally {
    globalThis.fetch = originalFetch;
    if (previous === undefined) {
      delete process.env.NEXT_PUBLIC_AI_ENGINE_URL;
    } else {
      process.env.NEXT_PUBLIC_AI_ENGINE_URL = previous;
    }
  }
});

test("queryBusiness accepts inventory_value query_type and returns the backend message", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        success: true,
        query_type: "inventory_value",
        result: {
          total: 153000,
          currency: "ETB",
          items: [{ item: "Shoes", quantity: 34, unit_cost: 4500, value: 153000 }],
        },
        message: "Your current inventory is worth 153,000 ETB (34 Shoes).",
      }),
      { status: 200 },
    );

  try {
    const result = await queryBusiness(
      {
        business_id: "business_123",
        language: "am",
        query: "What is my inventory value?",
      },
      { Authorization: "Bearer valid-jwt-token" },
    );

    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.data.query_type, "inventory_value");
      assert.equal(
        result.data.message,
        "Your current inventory is worth 153,000 ETB (34 Shoes).",
      );
      assert.deepEqual(result.data.result, {
        total: 153000,
        currency: "ETB",
        items: [{ item: "Shoes", quantity: 34, unit_cost: 4500, value: 153000 }],
      });
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("getDashboardSummary preserves optional currency_breakdown and inventory.all_items", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        sales_today: { amount: 3000, currency: "ETB", count: 2 },
        expenses_today: { amount: 500, currency: "ETB", count: 1 },
        customer_debt: { total: 0, currency: "ETB", customers: [] },
        inventory: {
          total_items: 2,
          low_stock_count: 0,
          items: [],
          all_items: [
            { item: "Shoes", quantity: 34, unit: "pcs" },
            { item: "Socks", quantity: 25, unit: "pcs" },
          ],
        },
        recent_activity: [],
        currency_breakdown: {
          sales_today: { ETB: 3000, USD: 50 },
        },
      }),
      { status: 200 },
    );

  try {
    const res = await getDashboardSummary({ Authorization: "Bearer valid-jwt-token" });
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.data.inventory.all_items?.length, 2);
      assert.deepEqual(res.data.currency_breakdown, {
        sales_today: { ETB: 3000, USD: 50 },
      });
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("listEvents builds query params, attaches Bearer auth, and parses paginated records", async () => {
  let requestedUrl: string | null = null;
  let capturedMethod: string | undefined;
  let capturedAuth: string | null = null;
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (input, init) => {
    requestedUrl = typeof input === "string" ? input : input.toString();
    capturedMethod = init?.method;
    capturedAuth = new Headers(init?.headers).get("Authorization");
    return new Response(
      JSON.stringify({
        success: true,
        items: [
          {
            id: "evt_10",
            event_type: "sale",
            language: "en",
            data: { item: "shoes", quantity: 2, amount: 4000, currency: "ETB", date: "2026-10-08" },
            created_at: "2026-10-08T10:00:00Z",
            updated_at: null,
          },
        ],
        total: 25,
        limit: 20,
        offset: 0,
      }),
      { status: 200 },
    );
  };

  try {
    const result = await listEvents(
      {
        types: ["sale", "purchase"],
        start: "2026-10-01",
        end: "2026-10-31",
        limit: 20,
        offset: 0,
      },
      { Authorization: "Bearer records-jwt" },
    );

    assert.equal(result.ok, true);
    assert.equal(capturedMethod, "GET");
    assert.equal(capturedAuth, "Bearer records-jwt");
    assert.equal(
      requestedUrl,
      "https://api.example.com/api/v1/events?types=sale%2Cpurchase&start=2026-10-01&end=2026-10-31&limit=20&offset=0",
    );
    if (result.ok) {
      assert.equal(result.data.total, 25);
      assert.equal(result.data.limit, 20);
      assert.equal(result.data.offset, 0);
      assert.equal(result.data.items.length, 1);
      assert.equal(result.data.items[0].id, "evt_10");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("listEvents rejects unauthenticated request without calling fetch and maps 400 validation errors", async () => {
  let fetchCalled = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalled = true;
    return new Response(
      JSON.stringify({
        success: false,
        error: { code: "VALIDATION_ERROR", message: "start date must be on or before end date." },
      }),
      { status: 400 },
    );
  };

  try {
    const unauth = await listEvents({ limit: 20, offset: 0 });
    assert.equal(fetchCalled, false);
    assert.equal(unauth.ok, false);
    if (!unauth.ok) {
      assert.equal(unauth.status, 401);
      assert.equal(unauth.code, "UNAUTHORIZED");
    }

    const badRange = await listEvents(
      { start: "2026-10-10", end: "2026-10-01" },
      { Authorization: "Bearer records-jwt" },
    );
    assert.equal(fetchCalled, true);
    assert.equal(badRange.ok, false);
    if (!badRange.ok) {
      assert.equal(badRange.status, 400);
      assert.equal(badRange.code, "VALIDATION_ERROR");
      assert.match(badRange.message, /start date/i);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("getEvent requests single record with auth and maps 404 to clear record-not-found message", async () => {
  let requestedUrl: string | null = null;
  let capturedMethod: string | undefined;
  const originalFetch = globalThis.fetch;

  try {
    globalThis.fetch = async (input, init) => {
      requestedUrl = typeof input === "string" ? input : input.toString();
      capturedMethod = init?.method;
      return new Response(
        JSON.stringify({
          success: true,
          event: {
            id: "evt/special 1",
            event_type: "expense",
            language: "en",
            data: { description: "Rent", amount: 5000, currency: "ETB", date: "2026-10-05" },
            created_at: "2026-10-05T08:00:00Z",
            updated_at: null,
          },
        }),
        { status: 200 },
      );
    };

    const okRes = await getEvent("evt/special 1", { Authorization: "Bearer jwt-1" });
    assert.equal(okRes.ok, true);
    assert.equal(capturedMethod, "GET");
    assert.equal(requestedUrl, "https://api.example.com/api/v1/events/evt%2Fspecial%201");
    if (okRes.ok) {
      assert.equal(okRes.data.event.event_type, "expense");
    }

    // 404 with standard backend error envelope
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          success: false,
          error: { code: "NOT_FOUND", message: "Record not found." },
        }),
        { status: 404 },
      );
    const notFoundEnvelope = await getEvent("missing-1", { Authorization: "Bearer jwt-1" });
    assert.equal(notFoundEnvelope.ok, false);
    if (!notFoundEnvelope.ok) {
      assert.equal(notFoundEnvelope.status, 404);
      assert.equal(notFoundEnvelope.code, "NOT_FOUND");
      assert.equal(notFoundEnvelope.message, "Record not found.");
    }

    // 404 with generic FastAPI detail "Not Found" still maps to clear "Record not found."
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ detail: "Not Found" }), { status: 404 });
    const notFoundGeneric = await getEvent("missing-2", { Authorization: "Bearer jwt-1" });
    assert.equal(notFoundGeneric.ok, false);
    if (!notFoundGeneric.ok) {
      assert.equal(notFoundGeneric.status, 404);
      assert.equal(notFoundGeneric.code, "NOT_FOUND");
      assert.equal(notFoundGeneric.message, "Record not found.");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("updateEvent sends PATCH with full data payload and maps 404 and 400 validation/clarification errors", async () => {
  let requestedUrl: string | null = null;
  let capturedMethod: string | undefined;
  let capturedBody: string | null = null;
  let capturedAuth: string | null = null;
  const originalFetch = globalThis.fetch;

  try {
    globalThis.fetch = async (input, init) => {
      requestedUrl = typeof input === "string" ? input : input.toString();
      capturedMethod = init?.method;
      capturedBody = typeof init?.body === "string" ? init.body : null;
      capturedAuth = new Headers(init?.headers).get("Authorization");
      return new Response(
        JSON.stringify({
          success: true,
          event: {
            id: "evt_42",
            event_type: "sale",
            language: "en",
            data: { item: "shirts", quantity: 4, unit: "pcs", amount: 1200, currency: "ETB", date: "2026-10-08" },
            created_at: "2026-10-08T08:00:00Z",
            updated_at: "2026-10-08T09:30:00Z",
          },
          message: "sale updated: 4 shirts for 1,200 ETB",
        }),
        { status: 200 },
      );
    };

    const updated = await updateEvent(
      "evt_42",
      { item: "shirts", quantity: 4, unit: "pcs", amount: 1200, currency: "ETB", date: "2026-10-08" },
      { Authorization: "Bearer patch-jwt" },
    );

    assert.equal(updated.ok, true);
    assert.equal(capturedMethod, "PATCH");
    assert.equal(capturedAuth, "Bearer patch-jwt");
    assert.equal(requestedUrl, "https://api.example.com/api/v1/events/evt_42");
    assert.deepEqual(JSON.parse(capturedBody ?? "{}"), {
      data: { item: "shirts", quantity: 4, unit: "pcs", amount: 1200, currency: "ETB", date: "2026-10-08" },
    });
    if (updated.ok) {
      assert.equal(updated.data.event.updated_at, "2026-10-08T09:30:00Z");
      assert.match(updated.data.message, /updated/i);
    }

    // 400 needs_clarification error shape
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          success: false,
          status: "needs_clarification",
          message: "Amount must be greater than zero.",
          missing_fields: ["amount"],
        }),
        { status: 400 },
      );
    const clarificationErr = await updateEvent(
      "evt_42",
      { item: "shirts", quantity: 4, amount: 0, currency: "ETB" },
      { Authorization: "Bearer patch-jwt" },
    );
    assert.equal(clarificationErr.ok, false);
    if (!clarificationErr.ok) {
      assert.equal(clarificationErr.status, 400);
      assert.equal(clarificationErr.kind, "clarification");
      assert.deepEqual(clarificationErr.missing_fields, ["amount"]);
      assert.equal(clarificationErr.message, "Amount must be greater than zero.");
    }

    // 404 not found
    globalThis.fetch = async () => new Response(JSON.stringify({}), { status: 404 });
    const missingErr = await updateEvent(
      "evt_missing",
      { item: "shirts", quantity: 4, amount: 1200, currency: "ETB" },
      { Authorization: "Bearer patch-jwt" },
    );
    assert.equal(missingErr.ok, false);
    if (!missingErr.ok) {
      assert.equal(missingErr.status, 404);
      assert.equal(missingErr.code, "NOT_FOUND");
      assert.equal(missingErr.message, "Record not found.");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("deleteEvent sends DELETE with auth, handles idempotent 200, and maps 404", async () => {
  let requestedUrl: string | null = null;
  let capturedMethod: string | undefined;
  let capturedAuth: string | null = null;
  const originalFetch = globalThis.fetch;

  try {
    // Rejects unauthenticated without calling fetch
    let called = false;
    globalThis.fetch = async () => {
      called = true;
      return new Response(JSON.stringify({}), { status: 200 });
    };
    const unauth = await deleteEvent("evt_99");
    assert.equal(called, false);
    assert.equal(unauth.ok, false);

    // Authorized DELETE -> 200
    globalThis.fetch = async (input, init) => {
      requestedUrl = typeof input === "string" ? input : input.toString();
      capturedMethod = init?.method;
      capturedAuth = new Headers(init?.headers).get("Authorization");
      return new Response(
        JSON.stringify({
          success: true,
          event_id: "evt_99",
          deleted_at: "2026-10-08T12:00:00Z",
          message: "Record deleted.",
        }),
        { status: 200 },
      );
    };

    const deleted = await deleteEvent("evt_99", { Authorization: "Bearer del-jwt" });
    assert.equal(deleted.ok, true);
    assert.equal(capturedMethod, "DELETE");
    assert.equal(capturedAuth, "Bearer del-jwt");
    assert.equal(requestedUrl, "https://api.example.com/api/v1/events/evt_99");
    if (deleted.ok) {
      assert.equal(deleted.data.event_id, "evt_99");
      assert.equal(deleted.data.deleted_at, "2026-10-08T12:00:00Z");
      assert.equal(deleted.data.message, "Record deleted.");
    }

    // 404 not found
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          success: false,
          error: { code: "NOT_FOUND", message: "Record not found." },
        }),
        { status: 404 },
      );
    const missing = await deleteEvent("evt_other_biz", { Authorization: "Bearer del-jwt" });
    assert.equal(missing.ok, false);
    if (!missing.ok) {
      assert.equal(missing.status, 404);
      assert.equal(missing.code, "NOT_FOUND");
      assert.equal(missing.message, "Record not found.");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("interpretText maps reply_kind 'busy', HTTP 429, HTTP 503 provider_busy, and unreachable engine to busy results", async () => {
  const previous = process.env.NEXT_PUBLIC_AI_ENGINE_URL;
  process.env.NEXT_PUBLIC_AI_ENGINE_URL = "https://ai.example.com";
  const originalFetch = globalThis.fetch;

  try {
    // HTTP 200 clarification with reply_kind: "busy" and retry_after_seconds
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          type: "clarification",
          question: "Meri is busy right now. Please try again in a minute.",
          missing_fields: [],
          reply_kind: "busy",
          retry_after_seconds: 60,
        }),
        { status: 200, headers: { "Retry-After": "60" } },
      );

    const okBusy = await interpretText("I sold 3 shoes for 9000 birr", "en");
    assert.equal(okBusy.ok, true);
    if (okBusy.ok && okBusy.data.type === "clarification") {
      assert.equal(okBusy.data.reply_kind, "busy");
      assert.equal(okBusy.data.retry_after_seconds, 60);
      assert.equal(
        okBusy.data.question,
        "Meri is busy right now. Please try again in a minute.",
      );
    }

    // HTTP 200 reply_kind: "busy" falls back to Retry-After header when body omits retry_after_seconds
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          type: "clarification",
          question: "Meri is busy right now. Please try again in a minute.",
          missing_fields: [],
          reply_kind: "busy",
        }),
        { status: 200, headers: { "Retry-After": "45" } },
      );

    const headerBusy = await interpretText("I sold 3 shoes", "en");
    assert.equal(headerBusy.ok, true);
    if (headerBusy.ok && headerBusy.data.type === "clarification") {
      assert.equal(headerBusy.data.reply_kind, "busy");
      assert.equal(headerBusy.data.retry_after_seconds, 45);
    }

    // HTTP 429 maps to ApiFailure kind: "busy"
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ detail: "Too Many Requests" }), {
        status: 429,
        headers: { "Retry-After": "30" },
      });

    const tooMany = await interpretText("I sold 3 shoes", "en");
    assert.equal(tooMany.ok, false);
    if (!tooMany.ok) {
      assert.equal(tooMany.kind, "busy");
      assert.equal(tooMany.status, 429);
      assert.equal(tooMany.retry_after_seconds, 30);
      assert.equal(
        tooMany.message,
        "Meri is busy right now. Please try again in a minute.",
      );
    }

    // HTTP 503 provider_busy maps to ApiFailure kind: "busy" preserving message & retry_after_seconds
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          error: "provider_busy",
          message: "Meri is busy right now. Please try again in a minute.",
          retry_after_seconds: 50,
        }),
        { status: 503 },
      );

    const providerBusy = await interpretText("I sold 3 shoes", "en");
    assert.equal(providerBusy.ok, false);
    if (!providerBusy.ok) {
      assert.equal(providerBusy.kind, "busy");
      assert.equal(providerBusy.status, 503);
      assert.equal(providerBusy.retry_after_seconds, 50);
      assert.equal(
        providerBusy.message,
        "Meri is busy right now. Please try again in a minute.",
      );
    }

    // Unreachable engine (fetch throws) maps to friendly busy result
    globalThis.fetch = async () => {
      throw new TypeError("fetch failed");
    };

    const unreachable = await interpretText("I sold 3 shoes", "en");
    assert.equal(unreachable.ok, false);
    if (!unreachable.ok) {
      assert.equal(unreachable.kind, "busy");
      assert.equal(
        unreachable.message,
        "Meri is busy right now. Please try again in a minute.",
      );
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (previous === undefined) {
      delete process.env.NEXT_PUBLIC_AI_ENGINE_URL;
    } else {
      process.env.NEXT_PUBLIC_AI_ENGINE_URL = previous;
    }
  }
});




test("createEvent and updateEvent append allow_oversell=true query param only when allowOversell is true without extra body fields", async () => {
  const originalFetch = globalThis.fetch;
  const captured: Array<{ url: string; method?: string; body: Record<string, unknown> }> = [];

  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    captured.push({
      url,
      method: init?.method,
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
    });
    return new Response(
      JSON.stringify({
        success: true,
        event: {
          id: "evt_stock_1",
          event_type: "sale",
          data: { item: "shirts", quantity: 5, amount: 2500, currency: "ETB" },
        },
        message: "Sale saved.",
      }),
      { status: 201 },
    );
  };

  try {
    const payload = {
      business_id: "business_123",
      language: "en",
      event_type: "sale" as const,
      data: { item: "shirts", quantity: 5, amount: 2500, currency: "ETB" },
    };
    const headers = { Authorization: "Bearer valid-jwt" };

    const normalCreate = await createEvent(payload, headers);
    assert.equal(normalCreate.ok, true);

    const overrideCreate = await createEvent(payload, headers, {
      allowOversell: true,
      idempotencyKey: "key-oversell-1",
    });
    assert.equal(overrideCreate.ok, true);

    const normalPatch = await updateEvent("evt_stock_1", payload.data, headers);
    assert.equal(normalPatch.ok, true);

    const overridePatch = await updateEvent("evt_stock_1", payload.data, headers, {
      allowOversell: true,
    });
    assert.equal(overridePatch.ok, true);

    assert.equal(captured[0].url, "https://api.example.com/api/v1/events");
    assert.equal(captured[1].url, "https://api.example.com/api/v1/events?allow_oversell=true");
    assert.equal("allow_oversell" in captured[1].body, false);
    assert.equal("allowOversell" in captured[1].body, false);

    assert.equal(captured[2].url, "https://api.example.com/api/v1/events/evt_stock_1");
    assert.equal(
      captured[3].url,
      "https://api.example.com/api/v1/events/evt_stock_1?allow_oversell=true",
    );
    assert.deepEqual(Object.keys(captured[3].body), ["data"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("createEvent and updateEvent parse HTTP 409 INSUFFICIENT_STOCK into a typed error with item, available, requested, and unit", async () => {
  const originalFetch = globalThis.fetch;
  const authHeaders = { Authorization: "Bearer valid-jwt" };
  const salePayload = {
    business_id: "business_123",
    language: "en",
    event_type: "sale" as const,
    data: { item: "shirts", quantity: 5, amount: 2500, currency: "ETB" },
  };

  try {
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          success: false,
          error: {
            code: "INSUFFICIENT_STOCK",
            message: "Only 2 shirts in stock, but this sale is for 5.",
            details: {
              item: "shirts",
              available: 2,
              requested: 5,
              unit: "pcs",
            },
          },
        }),
        { status: 409 },
      );

    const createRes = await createEvent(salePayload, authHeaders);
    assert.equal(createRes.ok, false);
    assert.equal(isInsufficientStockFailure(createRes), true);
    if (isInsufficientStockFailure(createRes)) {
      assert.equal(createRes.status, 409);
      assert.equal(createRes.code, "INSUFFICIENT_STOCK");
      assert.equal(
        createRes.message,
        "Only 2 shirts in stock, but this sale is for 5.",
      );
      assert.deepEqual(createRes.details, {
        item: "shirts",
        available: 2,
        requested: 5,
        unit: "pcs",
      });
    }

    // Also handles null unit on PATCH
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          success: false,
          error: {
            code: "INSUFFICIENT_STOCK",
            message: "Only 3 shirts in stock, but this sale is for 6.",
            details: {
              item: "shirts",
              available: 3,
              requested: 6,
              unit: null,
            },
          },
        }),
        { status: 409 },
      );

    const patchRes = await updateEvent("evt_1", salePayload.data, authHeaders);
    assert.equal(isInsufficientStockFailure(patchRes), true);
    if (isInsufficientStockFailure(patchRes)) {
      assert.equal(patchRes.details.unit, null);
      assert.equal(patchRes.details.available, 3);
      assert.equal(patchRes.details.requested, 6);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("interpretText sends context.recent_event and parses update_event and debt_payment results", async () => {
  const previous = process.env.NEXT_PUBLIC_AI_ENGINE_URL;
  process.env.NEXT_PUBLIC_AI_ENGINE_URL = "https://ai.example.com";
  const originalFetch = globalThis.fetch;
  const capturedBodies: Array<Record<string, unknown>> = [];

  try {
    globalThis.fetch = async (_input, init) => {
      capturedBodies.push(
        JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      );
      return new Response(
        JSON.stringify({
          type: "update_event",
          event_id: "evt_42",
          event_type: "sale",
          data: { item: "shirts", quantity: 4, amount: 2000, currency: "ETB" },
          changes: {
            quantity: { from: 3, to: 4 },
            amount: { from: 1500, to: 2000 },
          },
          message: "Updated sale to 4 shirts (2,000 ETB).",
        }),
        { status: 200 },
      );
    };

    const updateRes = await interpretText("no, I meant 4", "en", {
      recent_event: {
        id: "evt_42",
        event_type: "sale",
        item: "shirts",
        quantity: 3,
        amount: 1500,
        unit_price: 500,
        currency: "etb",
        paid_amount: 0,
        customer: "Abebe",
      },
    });

    assert.equal(updateRes.ok, true);
    assert.deepEqual(capturedBodies[0], {
      text: "no, I meant 4",
      language: "en",
      context: {
        recent_event: {
          id: "evt_42",
          event_type: "sale",
          item: "shirts",
          quantity: 3,
          amount: 1500,
          unit_price: 500,
          currency: "ETB",
          customer: "Abebe",
          paid_amount: 0,
        },
      },
    });
    if (updateRes.ok && updateRes.data.type === "update_event") {
      assert.equal(updateRes.data.event_id, "evt_42");
      assert.equal(updateRes.data.event_type, "sale");
      assert.deepEqual(updateRes.data.changes, {
        quantity: { from: 3, to: 4 },
        amount: { from: 1500, to: 2000 },
      });
    }

    // Accepts debt_payment create_event
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          type: "create_event",
          event_type: "debt_payment",
          data: { customer: "Abebe", amount: 400, currency: "ETB" },
        }),
        { status: 200 },
      );

    const repayRes = await interpretText("Abebe paid back 400 birr", "en");
    assert.equal(repayRes.ok, true);
    if (repayRes.ok && repayRes.data.type === "create_event") {
      assert.equal(repayRes.data.event_type, "debt_payment");
      assert.equal(repayRes.data.data.amount, 400);
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (previous === undefined) {
      delete process.env.NEXT_PUBLIC_AI_ENGINE_URL;
    } else {
      process.env.NEXT_PUBLIC_AI_ENGINE_URL = previous;
    }
  }
});

test("interpretText parses bulk_delete interpretation results", async () => {
  const previous = process.env.NEXT_PUBLIC_AI_ENGINE_URL;
  process.env.NEXT_PUBLIC_AI_ENGINE_URL = "https://ai.example.com";
  const originalFetch = globalThis.fetch;

  try {
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          type: "bulk_delete",
          scope: "sale",
          event_types: ["sale"],
          confirmed: true,
        }),
        { status: 200 },
      );

    const res = await interpretText("Yes, delete all sales", "en");
    assert.equal(res.ok, true);
    if (res.ok && res.data.type === "bulk_delete") {
      assert.equal(res.data.scope, "sale");
      assert.deepEqual(res.data.event_types, ["sale"]);
      assert.equal(res.data.confirmed, true);
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (previous === undefined) {
      delete process.env.NEXT_PUBLIC_AI_ENGINE_URL;
    } else {
      process.env.NEXT_PUBLIC_AI_ENGINE_URL = previous;
    }
  }
});

test("bulkDeleteEvents sends authenticated POST /api/v1/events/bulk-delete and rejects unauthenticated requests", async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl: string | null = null;
  let capturedMethod: string | undefined;
  let capturedAuth: string | null = null;
  let capturedBody: string | null = null;

  try {
    let called = false;
    globalThis.fetch = async () => {
      called = true;
      return new Response(JSON.stringify({}), { status: 200 });
    };
    const unauth = await bulkDeleteEvents({ confirm: true });
    assert.equal(called, false);
    assert.equal(unauth.ok, false);
    if (!unauth.ok) {
      assert.equal(unauth.status, 401);
      assert.equal(unauth.code, "UNAUTHORIZED");
    }

    globalThis.fetch = async (input, init) => {
      capturedUrl = typeof input === "string" ? input : input.toString();
      capturedMethod = init?.method;
      capturedAuth = new Headers(init?.headers).get("Authorization");
      capturedBody = typeof init?.body === "string" ? init.body : null;
      return new Response(
        JSON.stringify({
          success: true,
          deleted_count: 3,
          types: ["sale"],
          deleted_at: "2026-10-08T12:00:00Z",
          message: "Deleted 3 sales records.",
        }),
        { status: 200 },
      );
    };

    const res = await bulkDeleteEvents(
      { confirm: true, types: ["sale"] },
      { Authorization: "Bearer bulk-jwt" },
    );
    assert.equal(res.ok, true);
    assert.equal(capturedMethod, "POST");
    assert.equal(capturedAuth, "Bearer bulk-jwt");
    assert.equal(
      capturedUrl,
      "https://api.example.com/api/v1/events/bulk-delete",
    );
    assert.deepEqual(JSON.parse(capturedBody ?? "{}"), {
      confirm: true,
      types: ["sale"],
    });
    if (res.ok) {
      assert.equal(res.data.deleted_count, 3);
      assert.deepEqual(res.data.types, ["sale"]);
      assert.equal(res.data.message, "Deleted 3 sales records.");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
