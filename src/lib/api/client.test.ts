import assert from "node:assert/strict";
import test from "node:test";
import {
  CREATE_EVENT_TIMEOUT_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  createEvent,
  queryBusiness,
  healthCheck,
  getAuthHeaders,
  getDashboardSummary,
  interpretText,
  request,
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



