import assert from "node:assert/strict";
import test from "node:test";
import type { EventRecord, InterpretationResult } from "@/lib/api/types";
import { formatTranslation, type Locale } from "@/lib/i18n";
import {
  isTextEventReady,
  isUnrelatedToPending,
  prepareInterpretationRequest,
  resolveAssistantTurn,
  type PendingClarification,
} from "./clarification";
import {
  buildRecentEventContext,
  buildSavedCardDisplay,
  clearRecentEventIfMatches,
  doesUpdateMatchRecentEvent,
  formatUpdateChanges,
  formatUpdateChangesSummary,
} from "./corrections";

function makeT(locale: Locale) {
  return (
    key: string,
    values?: Record<string, string | number | undefined | null>,
  ) => formatTranslation(key, values, locale);
}

test("buildRecentEventContext computes unit_price, preserves paid_amount 0, and clears on undo/delete", () => {
  const savedSale: EventRecord = {
    id: "evt_100",
    event_type: "sale",
    data: {
      item: "shirts",
      quantity: 3,
      amount: 1500,
      currency: "etb",
      customer: "Abebe",
      paid_amount: 0,
      date: "2026-10-08",
    },
  };

  const recent = buildRecentEventContext(savedSale);
  assert.deepEqual(recent, {
    id: "evt_100",
    event_type: "sale",
    item: "shirts",
    quantity: 3,
    amount: 1500,
    unit_price: 500,
    currency: "ETB",
    customer: "Abebe",
    paid_amount: 0,
    date: "2026-10-08",
  });

  // Matches tracked id, rejects unknown id
  assert.equal(doesUpdateMatchRecentEvent("evt_100", recent), true);
  assert.equal(doesUpdateMatchRecentEvent("evt_other", recent), false);
  assert.equal(doesUpdateMatchRecentEvent("evt_100", null), false);

  // Clearing with non-matching id preserves recent_event; matching id clears to null
  assert.strictEqual(clearRecentEventIfMatches(recent, "evt_other"), recent);
  assert.equal(clearRecentEventIfMatches(recent, "evt_100"), null);

  // Event without quantity omits unit_price cleanly
  const repayment: EventRecord = {
    id: "evt_200",
    event_type: "debt_payment",
    data: { customer: "Abebe", amount: 400, currency: "ETB" },
  };
  assert.deepEqual(buildRecentEventContext(repayment), {
    id: "evt_200",
    event_type: "debt_payment",
    amount: 400,
    currency: "ETB",
    customer: "Abebe",
  });

  // Invalid or unknown event returns null
  assert.equal(buildRecentEventContext(null), null);
  assert.equal(
    buildRecentEventContext({ id: "", event_type: "sale", data: {} }),
    null,
  );
});

test("formatUpdateChanges and formatUpdateChangesSummary format diffs cleanly in EN and AM", () => {
  const tEn = makeT("en");
  const tAm = makeT("am");

  const changes = {
    quantity: { from: 3, to: 4 },
    amount: { from: 1500, to: 2000 },
  };
  const data = {
    item: "shirts",
    quantity: 4,
    amount: 2000,
    currency: "ETB",
  };

  assert.equal(
    formatUpdateChangesSummary(changes, data, tEn),
    "Quantity 3 -> 4, Amount 1,500 -> 2,000 ETB",
  );

  const creditChanges = {
    paid_amount: { from: null, to: 600 },
    customer: { from: null, to: "Abebe" },
  };
  const formatted = formatUpdateChanges(creditChanges, { currency: "ETB" }, tEn);
  assert.deepEqual(
    formatted.map((entry) => entry.text),
    ["Paid none -> 600 ETB", "Customer none -> Abebe"],
  );

  const amSummary = formatUpdateChangesSummary(changes, data, tAm);
  assert.equal(amSummary.includes("correction."), false);
  assert.match(amSummary, /3 -> 4/);
  assert.match(amSummary, /1,500 -> 2,000 ETB/);
});

test("prepareInterpretationRequest forwards context.recent_event and resolveAssistantTurn maps update_event", () => {
  const recentEvent = buildRecentEventContext({
    id: "evt_sale_1",
    event_type: "sale",
    data: { item: "shirts", quantity: 3, amount: 1500, currency: "ETB" },
  });

  const prepared = prepareInterpretationRequest(null, "no, I meant 4", {
    recentEvent,
  });
  assert.deepEqual(prepared.context, {
    recent_event: recentEvent!,
  });

  const updateInterpretation: InterpretationResult = {
    type: "update_event",
    event_id: "evt_sale_1",
    event_type: "sale",
    data: { item: "shirts", quantity: 4, amount: 2000, currency: "ETB", date: null },
    changes: {
      quantity: { from: 3, to: 4 },
      amount: { from: 1500, to: 2000 },
    },
    message: "Update quantity to 4 shirts (2,000 ETB).",
  };

  const resolution = resolveAssistantTurn({
    userText: "no, I meant 4",
    continues: null,
    interpretation: updateInterpretation,
  });

  assert.equal(resolution.action, "await_update_confirmation");
  if (resolution.action === "await_update_confirmation") {
    assert.equal(resolution.eventId, "evt_sale_1");
    assert.equal(resolution.eventType, "sale");
    assert.equal("date" in resolution.data, false);
    assert.equal(resolution.data.quantity, 4);
    assert.equal(resolution.data.amount, 2000);
    assert.deepEqual(resolution.changes, updateInterpretation.changes);
    assert.equal(resolution.message, updateInterpretation.message);
  }
});

test("isTextEventReady validates debt_payment and customer clarification keeps name replies attached", () => {
  assert.equal(
    isTextEventReady("debt_payment", { customer: "Abebe", amount: 400, currency: "ETB" }),
    true,
  );
  assert.equal(
    isTextEventReady("debt_payment", { customer: "", amount: 400 }),
    false,
  );
  assert.equal(
    isTextEventReady("debt_payment", { customer: "Abebe", amount: 0 }),
    false,
  );

  const pendingCustomer: PendingClarification = {
    originalText: "I sold 2 shirts at 500 each, customer paid 600 and owes 400",
    question: "Who owes the remaining 400 ETB?",
    missingFields: ["customer"],
    priorAnswers: [],
  };
  assert.equal(isUnrelatedToPending("Abebe", pendingCustomer), false);
  assert.equal(isUnrelatedToPending("Ok, Abebe", pendingCustomer), false);
  assert.equal(isUnrelatedToPending("How much did I sell today?", pendingCustomer), true);
});

test("buildSavedCardDisplay formats credit sales and debt payments consistently", () => {
  const tEn = makeT("en");

  const creditSaleDisplay = buildSavedCardDisplay(
    {
      id: "evt_c1",
      event_type: "sale",
      data: {
        item: "shirts",
        quantity: 2,
        amount: 1000,
        paid_amount: 600,
        customer: "Abebe",
        currency: "ETB",
      },
    },
    "Sale recorded.",
    tEn,
  );
  assert.equal(creditSaleDisplay.headline, "2 shirts · 1,000 ETB");
  assert.equal(creditSaleDisplay.creditSummary, "Paid 600 ETB · Abebe owes 400 ETB");
  assert.equal(creditSaleDisplay.recordedItem, "shirts");

  const repaymentDisplay = buildSavedCardDisplay(
    {
      id: "evt_dp1",
      event_type: "debt_payment",
      data: { customer: "Abebe", amount: 400, currency: "ETB", note: "for shirts" },
    },
    "Debt payment recorded.",
    tEn,
  );
  assert.equal(repaymentDisplay.headline, "Abebe paid back 400 ETB");
  assert.equal(repaymentDisplay.creditSummary, null);

  const returnDisplay = buildSavedCardDisplay(
    {
      id: "evt_ret1",
      event_type: "sale_return",
      data: { item: "shirts", quantity: 2, amount: 450.5 },
    },
    "Return recorded.",
    tEn,
  );
  assert.equal(returnDisplay.headline, "2 shirts · 450.50 ETB");
  assert.equal(returnDisplay.creditSummary, null);
  assert.equal(returnDisplay.recordedItem, "shirts");
});
