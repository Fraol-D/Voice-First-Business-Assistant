import assert from "node:assert/strict";
import test from "node:test";
import { VoxideClient } from "@voxide/react";
import type { CreateEventRequest, CreateEventSuccess, ApiResult } from "@/lib/api/types";
import { createVoxideBindings, registerVoxideCapabilities } from "./client";

type CreateEventCall = {
  payload: CreateEventRequest;
  idempotencyKey?: string;
};

type VoxideClientWithExecute = VoxideClient & {
  _executeAction: (
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<{ status: string; result?: unknown; message?: string }>;
};

function makeSuccess(id = "ev-1"): ApiResult<CreateEventSuccess> {
  return {
    ok: true,
    status: 201,
    data: {
      success: true,
      event: { id, event_type: "sale", data: {} },
      message: "Recorded.",
    },
  };
}

test("Voxide record handlers never call createEvent when confirmation is declined via SDK or direct handler call", async () => {
  const calls: CreateEventCall[] = [];
  let promptCount = 0;

  const mockCreateEvent = async (
    payload: CreateEventRequest,
    _headers?: HeadersInit,
    options?: { idempotencyKey?: string },
  ) => {
    calls.push({ payload, idempotencyKey: options?.idempotencyKey });
    return makeSuccess();
  };

  // Path 1: Through real VoxideClient._executeAction with declined confirmation
  const client = new VoxideClient({ publicKey: "vox_pub_test_key" }) as VoxideClientWithExecute;
  registerVoxideCapabilities(client, {
    createEventFn: mockCreateEvent,
    confirmFn: () => {
      promptCount += 1;
      return false;
    },
  });

  const sdkResult = await client._executeAction("recordSale", {
    item: "Shoes",
    quantity: 2,
    amount: 12000,
    currency: "ETB",
  });
  assert.equal(sdkResult.status, "cancelled");
  assert.equal(promptCount, 1);
  assert.equal(calls.length, 0);

  // Path 2: Direct handler invocation bypassing SDK onConfirmation — handler still enforces confirmation
  const direct = createVoxideBindings({
    createEventFn: mockCreateEvent,
    confirmFn: () => {
      promptCount += 1;
      return false;
    },
  });

  const recordActionNames = [
    ["recordSale", { item: "Shoes", quantity: 2, amount: 12000 }],
    ["recordExpense", { description: "Rent", amount: 5000 }],
    ["recordPurchase", { item: "Shoes", quantity: 10, amount: 45000 }],
    ["recordAdjustment", { item: "Shoes", quantity: -1, reason: "damaged" }],
    ["recordDebt", { customer: "Hana", amount: 600, direction: "owed_to_business" }],
  ] as const;

  for (const [name, params] of recordActionNames) {
    const handler = direct.capabilities[name].handler;
    assert.ok(handler, `${name} should define a handler`);
    const result = (await handler(params)) as { ok: boolean; code?: string };
    assert.equal(result.ok, false, `${name} must abort when declined`);
    assert.equal(result.code, "CANCELLED", `${name} must report CANCELLED`);
  }

  assert.equal(promptCount, 1 + recordActionNames.length);
  assert.equal(calls.length, 0, "createEvent must never be called when confirmation is declined");
});

test("Voxide SDK confirmation prompts only once per action, sends a unique Idempotency-Key per invocation, and requires fresh confirmation on subsequent calls", async () => {
  const calls: CreateEventCall[] = [];
  let promptCount = 0;
  let keySeq = 0;

  const client = new VoxideClient({ publicKey: "vox_pub_test_key" }) as VoxideClientWithExecute;
  const bindings = registerVoxideCapabilities(client, {
    createEventFn: async (payload, _headers, options) => {
      calls.push({ payload, idempotencyKey: options?.idempotencyKey });
      return makeSuccess(`ev-${calls.length}`);
    },
    confirmFn: () => {
      promptCount += 1;
      return true;
    },
    generateKeyFn: () => `voxide-key-${++keySeq}`,
  });

  // First invocation via SDK: prompts once (SDK onConfirmation), does NOT prompt a second time in handler
  const first = await client._executeAction("recordPurchase", {
    item: "Shoes",
    quantity: 34,
    amount: 153000,
    currency: "ETB",
  });
  assert.equal(first.status, "success");
  assert.equal(promptCount, 1, "must not prompt twice when SDK already confirmed");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].idempotencyKey, "voxide-key-1");

  // Second invocation via SDK: prompts again and uses a fresh Idempotency-Key
  const second = await client._executeAction("recordSale", {
    item: "Shoes",
    quantity: 5,
    amount: 30000,
    currency: "ETB",
  });
  assert.equal(second.status, "success");
  assert.equal(promptCount, 2);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].idempotencyKey, "voxide-key-2");

  // Calling handler directly after prior confirmed SDK call must still prompt (single-use receipt was consumed)
  await bindings.capabilities.recordSale.handler!({
    item: "Shoes",
    quantity: 1,
    amount: 6000,
  });
  assert.equal(promptCount, 3);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].idempotencyKey, "voxide-key-3");
});

test("Voxide record handlers block concurrent double triggers with an in-flight lock", async () => {
  let resolveFirst!: (value: ApiResult<CreateEventSuccess>) => void;
  const calls: CreateEventCall[] = [];

  const bindings = createVoxideBindings({
    createEventFn: async (payload, _headers, options) => {
      calls.push({ payload, idempotencyKey: options?.idempotencyKey });
      return await new Promise<ApiResult<CreateEventSuccess>>((resolve) => {
        resolveFirst = resolve;
      });
    },
    confirmFn: () => true,
  });

  const firstPromise = bindings.capabilities.recordSale.handler!({
    item: "Shoes",
    quantity: 5,
    amount: 30000,
  });

  // While first request is in flight, a second trigger must be blocked before calling createEvent
  const secondResult = (await bindings.capabilities.recordSale.handler!({
    item: "Shoes",
    quantity: 5,
    amount: 30000,
  })) as { ok: boolean; code?: string };

  assert.equal(secondResult.ok, false);
  assert.equal(secondResult.code, "IN_FLIGHT");
  assert.equal(calls.length, 1);

  resolveFirst(makeSuccess("ev-first"));
  const firstResult = (await firstPromise) as ApiResult<CreateEventSuccess>;
  assert.equal(firstResult.ok, true);
  assert.equal(calls.length, 1);
});
