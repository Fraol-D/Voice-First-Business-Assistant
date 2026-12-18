import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { formatTranslation, type Locale } from "@/lib/i18n";
import {
  extractExplicitDate,
  formatForeignCurrencySummary,
  formatSalePurchaseConfirmation,
} from "./confirmation";
import { buildRecentEventContext, buildSavedCardDisplay } from "./corrections";

function makeT(locale: Locale) {
  return (
    key: string,
    values?: Record<string, string | number | undefined | null>,
  ) => formatTranslation(key, values, locale);
}

test("formats explicit sale and purchase total confirmations from parsed values", () => {
  const tEn = makeT("en");

  assert.equal(
    formatSalePurchaseConfirmation(
      "sale",
      { item: "sandals", quantity: 4, amount: 2000, currency: "ETB" },
      tEn,
    ),
    "Did you sell 4 sandals for 2,000 ETB total?",
  );

  assert.equal(
    formatSalePurchaseConfirmation(
      "sale",
      { item: "shoes", quantity: 30, amount: 90000, currency: "ETB" },
      tEn,
    ),
    "Did you sell 30 shoes for 90,000 ETB total?",
  );

  assert.equal(
    formatSalePurchaseConfirmation(
      "purchase",
      { item: "sandals", quantity: 4, amount: 2000, currency: "ETB" },
      tEn,
    ),
    "Did you buy 4 sandals for 2,000 ETB total?",
  );

  assert.equal(
    formatSalePurchaseConfirmation(
      "sale",
      { item: "jackets", quantity: 10, amount: 1250.5, currency: "USD" },
      tEn,
    ),
    "Did you sell 10 jackets for 1,250.50 USD total?",
  );

  assert.equal(
    formatSalePurchaseConfirmation(
      "sale",
      { item: "scarves", quantity: 5, amount: 1500, currency: "birr" },
      tEn,
    ),
    "Did you sell 5 scarves for 1,500 ETB total?",
  );
});

test("says 'each' only when the engine result explicitly indicates a unit price", () => {
  const tEn = makeT("en");

  assert.equal(
    formatSalePurchaseConfirmation(
      "sale",
      {
        item: "sandals",
        quantity: 4,
        amount: 500,
        currency: "ETB",
        amount_scope: "each",
      },
      tEn,
    ),
    "Did you sell 4 sandals for 500 ETB each?",
  );

  assert.equal(
    formatSalePurchaseConfirmation(
      "sale",
      {
        item: "sandals",
        quantity: 4,
        amount: 500,
        currency: "ETB",
        price_type: "unit_price",
      },
      tEn,
    ),
    "Did you sell 4 sandals for 500 ETB each?",
  );

  assert.equal(
    formatSalePurchaseConfirmation(
      "sale",
      {
        item: "sandals",
        quantity: 4,
        amount: 500,
        currency: "ETB",
        is_unit_price: true,
      },
      tEn,
    ),
    "Did you sell 4 sandals for 500 ETB each?",
  );

  assert.equal(
    formatSalePurchaseConfirmation(
      "sale",
      {
        item: "sandals",
        quantity: 4,
        unit_price: 500,
        currency: "ETB",
      },
      tEn,
    ),
    "Did you sell 4 sandals for 500 ETB each?",
  );

  assert.equal(
    formatSalePurchaseConfirmation(
      "purchase",
      {
        item: "sandals",
        quantity: 4,
        amount: 500,
        currency: "ETB",
        amount_scope: "per_unit",
      },
      tEn,
    ),
    "Did you buy 4 sandals for 500 ETB each?",
  );

  // Explicit total or total amount accompanied by unit_price stays "total"
  assert.equal(
    formatSalePurchaseConfirmation(
      "sale",
      {
        item: "sandals",
        quantity: 4,
        amount: 2000,
        unit_price: 500,
        currency: "ETB",
      },
      tEn,
    ),
    "Did you sell 4 sandals for 2,000 ETB total?",
  );

  assert.equal(
    formatSalePurchaseConfirmation(
      "sale",
      {
        item: "sandals",
        quantity: 4,
        amount: 2000,
        currency: "ETB",
        amount_scope: "total",
      },
      tEn,
    ),
    "Did you sell 4 sandals for 2,000 ETB total?",
  );
});

test("omits missing values instead of showing made-up quantities, prices, currencies, or dates", () => {
  const tEn = makeT("en");

  // Missing currency: no made-up ETB
  assert.equal(
    formatSalePurchaseConfirmation(
      "sale",
      { item: "sandals", quantity: 4, amount: 2000 },
      tEn,
    ),
    "Did you sell 4 sandals for 2,000 total?",
  );

  // Missing amount: no made-up 0 ETB
  assert.equal(
    formatSalePurchaseConfirmation(
      "sale",
      { item: "sandals", quantity: 4, currency: "ETB" },
      tEn,
    ),
    "Did you sell 4 sandals?",
  );

  // Missing quantity: no made-up 0 or 1
  assert.equal(
    formatSalePurchaseConfirmation(
      "sale",
      { item: "sandals", amount: 2000, currency: "ETB" },
      tEn,
    ),
    "Did you sell sandals for 2,000 ETB total?",
  );

  // Missing item: no made-up noun
  assert.equal(
    formatSalePurchaseConfirmation(
      "sale",
      { quantity: 4, amount: 2000, currency: "ETB" },
      tEn,
    ),
    "Did you sell 4 for 2,000 ETB total?",
  );

  // Missing quantity and item
  assert.equal(
    formatSalePurchaseConfirmation(
      "purchase",
      { amount: 2000, currency: "ETB" },
      tEn,
    ),
    "Did you make a purchase for 2,000 ETB total?",
  );

  // Everything missing or null
  assert.equal(
    formatSalePurchaseConfirmation(
      "sale",
      { item: null, quantity: null, amount: null, currency: null },
      tEn,
    ),
    "Did you make this sale?",
  );
  assert.equal(
    formatSalePurchaseConfirmation("purchase", {}, tEn),
    "Did you make this purchase?",
  );

  // Explicit date extraction never invents a date
  assert.equal(extractExplicitDate({}), null);
  assert.equal(extractExplicitDate({ date: null }), null);
  assert.equal(extractExplicitDate({ date: "   " }), null);
  assert.equal(extractExplicitDate({ date: "2026-11-06" }), "2026-11-06");
});

test("Amharic locale provides localized sale and purchase confirmation phrasing without raw keys", () => {
  const tAm = makeT("am");

  const saleTotal = formatSalePurchaseConfirmation(
    "sale",
    { item: "sandals", quantity: 4, amount: 2000, currency: "ETB" },
    tAm,
  );
  const saleEach = formatSalePurchaseConfirmation(
    "sale",
    {
      item: "sandals",
      quantity: 4,
      amount: 500,
      currency: "ETB",
      amount_scope: "each",
    },
    tAm,
  );
  const purchaseTotal = formatSalePurchaseConfirmation(
    "purchase",
    { item: "sandals", quantity: 4, amount: 2000, currency: "ETB" },
    tAm,
  );
  const purchaseEach = formatSalePurchaseConfirmation(
    "purchase",
    {
      item: "sandals",
      quantity: 4,
      amount: 500,
      currency: "ETB",
      amount_scope: "each",
    },
    tAm,
  );

  for (const sentence of [saleTotal, saleEach, purchaseTotal, purchaseEach]) {
    assert.equal(sentence.includes("manualModal."), false, sentence);
    assert.equal(sentence.includes("{"), false, sentence);
    assert.match(sentence, /4 sandals/);
  }
  assert.match(saleTotal, /2,000 ETB/);
  assert.match(saleEach, /500 ETB/);
  assert.notEqual(saleTotal, saleEach);
  assert.notEqual(saleTotal, purchaseTotal);

  assert.equal(formatTranslation("manualModal.retryRecord", undefined, "en"), "Try Again");
  const amRetry = formatTranslation("manualModal.retryRecord", undefined, "am");
  assert.notEqual(amRetry, "manualModal.retryRecord");
  assert.ok(amRetry.trim().length > 0);
});

test("assistant workspace never claims saved before createEvent succeeds, guards double-tap, and offers retry on failure", () => {
  const source = readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "../../components/assistant/assistant-workspace.tsx",
    ),
    "utf8",
  );

  // Uses explicit confirmation phrasing for parsed and manual sale/purchase
  assert.match(source, /formatSalePurchaseConfirmation\(eventType,\s*data,\s*t\)/);
  assert.match(source, /formatSalePurchaseConfirmation\("sale",\s*data,\s*t\)/);
  assert.match(source, /formatSalePurchaseConfirmation\("purchase",\s*data,\s*t\)/);

  // Manual form review never calls createEvent before user confirms
  const reviewStart = source.indexOf("function handleReview");
  const confirmStart = source.indexOf("async function confirmManualEvent");
  assert.ok(reviewStart > 0 && confirmStart > reviewStart);
  const reviewFn = source.slice(reviewStart, confirmStart);
  assert.equal(reviewFn.includes("createEvent"), false);
  assert.equal(reviewFn.includes("confirmRecordedEvent"), false);

  // Confirm handler checks both in-flight busyRef and post-success confirmedEventRef
  const confirmEnd = source.indexOf("function closeManual", confirmStart);
  assert.ok(confirmEnd > confirmStart);
  const confirmFn = source.slice(confirmStart, confirmEnd);

  const busyGuardIdx = confirmFn.indexOf("if (!pendingEvent || busyRef.current) return;");
  const confirmedGuardIdx = confirmFn.indexOf("if (confirmedEventRef.current === pendingEvent) return;");
  const postIdx = confirmFn.indexOf("await confirmRecordedEvent(");
  const failReturnIdx = confirmFn.indexOf("if (!result.ok)");
  const markConfirmedIdx = confirmFn.indexOf("confirmedEventRef.current = pendingEvent;");
  const recordedFeedIdx = confirmFn.indexOf("RECORDED_EVENT_BADGE_KEY");
  const saleCardIdx = confirmFn.indexOf('kind: "assistant-sale-expense"');

  assert.ok(busyGuardIdx >= 0);
  assert.ok(confirmedGuardIdx > busyGuardIdx);
  assert.ok(postIdx > confirmedGuardIdx);
  assert.ok(failReturnIdx > postIdx);
  assert.ok(markConfirmedIdx > failReturnIdx);
  assert.ok(recordedFeedIdx > markConfirmedIdx);
  assert.ok(saleCardIdx > markConfirmedIdx);

  // Modal renders alert error, retry button label on error, and explicit date only when present
  const modalStart = source.indexOf("{isManualModalOpen && (");
  const modalSrc = source.slice(modalStart);
  assert.match(modalSrc, /role="alert"/);
  assert.match(modalSrc, /formError \?[\s\S]*t\("manualModal\.retryRecord"\)/);
  assert.match(modalSrc, /extractExplicitDate\(pendingEvent\.request\.data\)/);
  assert.equal(modalSrc.includes("Record this?"), false);
});

test("formats sale_return confirmations cleanly in EN and AM including decimal prices", () => {
  const tEn = makeT("en");
  const tAm = makeT("am");

  assert.equal(
    formatSalePurchaseConfirmation(
      "sale_return",
      { item: "shirts", quantity: 2, amount: 450.5, currency: "ETB" },
      tEn,
    ),
    "Did a customer return 2 shirts for a refund of 450.50 ETB total?",
  );

  assert.equal(
    formatSalePurchaseConfirmation(
      "sale_return",
      {
        item: "shirts",
        quantity: 2,
        amount: 225.25,
        currency: "ETB",
        amount_scope: "each",
      },
      tEn,
    ),
    "Did a customer return 2 shirts for a refund of 225.25 ETB each?",
  );

  assert.equal(
    formatSalePurchaseConfirmation(
      "sale_return",
      { item: "shirts", quantity: 2 },
      tEn,
    ),
    "Did a customer return 2 shirts?",
  );

  assert.equal(
    formatSalePurchaseConfirmation(
      "sale_return",
      { amount: 450, currency: "ETB" },
      tEn,
    ),
    "Did you issue a return refund of 450 ETB total?",
  );

  assert.equal(
    formatSalePurchaseConfirmation("sale_return", {}, tEn),
    "Did you record this return / refund?",
  );

  const amTotal = formatSalePurchaseConfirmation(
    "sale_return",
    { item: "shirts", quantity: 2, amount: 450.5, currency: "ETB" },
    tAm,
  );
  const amEach = formatSalePurchaseConfirmation(
    "sale_return",
    {
      item: "shirts",
      quantity: 2,
      amount: 225.25,
      currency: "ETB",
      amount_scope: "each",
    },
    tAm,
  );
  for (const sentence of [amTotal, amEach]) {
    assert.equal(sentence.includes("manualModal."), false, sentence);
    assert.equal(sentence.includes("{"), false, sentence);
    assert.match(sentence, /2 shirts/);
  }
  assert.match(amTotal, /450\.50 ETB/);
  assert.notEqual(amTotal, amEach);
});

test("formats foreign currency conversion metadata in confirmations and saved card displays without altering non-FX strings", () => {
  const tEn = makeT("en");
  const tAm = makeT("am");

  // With exchange_rate
  assert.equal(
    formatForeignCurrencySummary(
      {
        amount: 6000,
        currency: "ETB",
        original_amount: 50,
        original_currency: "USD",
        exchange_rate: 120,
      },
      tEn,
    ),
    "Converted from 50 USD at 120 ETB/USD",
  );

  // Without exchange_rate (direct ETB equivalent)
  assert.equal(
    formatForeignCurrencySummary(
      {
        amount: 13000,
        currency: "ETB",
        original_amount: 100,
        original_currency: "eur",
      },
      tEn,
    ),
    "Converted from 100 EUR",
  );

  // Decimal exchange rate and original amount
  assert.equal(
    formatForeignCurrencySummary(
      {
        amount: 12550,
        currency: "ETB",
        original_amount: 100.5,
        original_currency: "USD",
        exchange_rate: 125.5,
      },
      tEn,
    ),
    "Converted from 100.50 USD at 125.5 ETB/USD",
  );

  // Non-FX or same-currency metadata returns null
  assert.equal(
    formatForeignCurrencySummary({ amount: 2000, currency: "ETB" }, tEn),
    null,
  );
  assert.equal(
    formatForeignCurrencySummary(
      { amount: 2000, currency: "ETB", original_amount: 2000, original_currency: "ETB" },
      tEn,
    ),
    null,
  );
  assert.equal(
    formatForeignCurrencySummary(
      { amount: 2000, currency: "ETB", original_amount: 0, original_currency: "USD" },
      tEn,
    ),
    null,
  );

  // Sale / purchase confirmations append FX conversion cleanly
  assert.equal(
    formatSalePurchaseConfirmation(
      "sale",
      {
        item: "shoes",
        quantity: 2,
        amount: 6000,
        currency: "ETB",
        original_amount: 50,
        original_currency: "USD",
        exchange_rate: 120,
      },
      tEn,
    ),
    "Did you sell 2 shoes for 6,000 ETB total? (Converted from 50 USD at 120 ETB/USD)",
  );

  assert.equal(
    formatSalePurchaseConfirmation(
      "purchase",
      {
        item: "jackets",
        quantity: 5,
        amount: 13000,
        currency: "ETB",
        original_amount: 100,
        original_currency: "EUR",
      },
      tEn,
    ),
    "Did you buy 5 jackets for 13,000 ETB total? (Converted from 100 EUR)",
  );

  // Amharic FX confirmation has no raw translation keys or placeholders
  const amFx = formatSalePurchaseConfirmation(
    "sale",
    {
      item: "shoes",
      quantity: 2,
      amount: 6000,
      currency: "ETB",
      original_amount: 50,
      original_currency: "USD",
      exchange_rate: 120,
    },
    tAm,
  );
  assert.equal(amFx.includes("cards."), false, amFx);
  assert.equal(amFx.includes("{"), false, amFx);
  assert.match(amFx, /6,000 ETB/);
  assert.match(amFx, /50 USD/);
  assert.match(amFx, /120 ETB\/USD/);

  // Saved card display and recent event context surface FX metadata
  const savedFxSale = buildSavedCardDisplay(
    {
      id: "evt_fx_1",
      event_type: "sale",
      data: {
        item: "shoes",
        quantity: 2,
        amount: 6000,
        currency: "ETB",
        original_amount: 50,
        original_currency: "USD",
        exchange_rate: 120,
      },
    },
    "Sale recorded.",
    tEn,
  );
  assert.equal(savedFxSale.headline, "2 shoes · 6,000 ETB");
  assert.equal(
    savedFxSale.conversionSummary,
    "Converted from 50 USD at 120 ETB/USD",
  );

  const recentFx = buildRecentEventContext({
    id: "evt_fx_1",
    event_type: "sale",
    data: {
      item: "shoes",
      quantity: 2,
      amount: 6000,
      currency: "ETB",
      original_amount: 50,
      original_currency: "usd",
      exchange_rate: 120,
    },
  });
  assert.equal(recentFx?.original_amount, 50);
  assert.equal(recentFx?.original_currency, "USD");
  assert.equal(recentFx?.exchange_rate, 120);
});
