import assert from "node:assert/strict";
import test from "node:test";
import { formatTranslation, type Locale } from "@/lib/i18n";
import {
  extractDebtPaymentNote,
  extractSalePaymentBreakdown,
  formatDebtPaymentHeadline,
  formatSalePaidOwedCompact,
  formatSalePaymentSummary,
} from "./credit";

function makeT(locale: Locale) {
  return (
    key: string,
    values?: Record<string, string | number | undefined | null>,
  ) => formatTranslation(key, values, locale);
}

test("extractSalePaymentBreakdown treats absent/null paid_amount as fully paid and computes unpaid portions", () => {
  // Backward compatible: absent paid_amount
  const legacy = extractSalePaymentBreakdown({
    item: "shirts",
    quantity: 2,
    amount: 1000,
    currency: "ETB",
  });
  assert.deepEqual(legacy, {
    amount: 1000,
    paidAmount: 1000,
    owedAmount: 0,
    currency: "ETB",
    customer: null,
    isCredit: false,
    isFullCredit: false,
    isPartialCredit: false,
  });

  // Explicit null paid_amount -> fully paid
  const nulled = extractSalePaymentBreakdown({
    amount: 1000,
    paid_amount: null,
    currency: "ETB",
  });
  assert.equal(nulled?.isCredit, false);
  assert.equal(nulled?.owedAmount, 0);

  // Full credit: paid_amount = 0
  const fullCredit = extractSalePaymentBreakdown({
    amount: 1000,
    paid_amount: 0,
    customer: "Abebe",
    currency: "ETB",
  });
  assert.deepEqual(fullCredit, {
    amount: 1000,
    paidAmount: 0,
    owedAmount: 1000,
    currency: "ETB",
    customer: "Abebe",
    isCredit: true,
    isFullCredit: true,
    isPartialCredit: false,
  });

  // Partial payment
  const partial = extractSalePaymentBreakdown({
    amount: 1000,
    paid_amount: 600,
    customer: "Abebe",
    currency: "USD",
  });
  assert.deepEqual(partial, {
    amount: 1000,
    paidAmount: 600,
    owedAmount: 400,
    currency: "USD",
    customer: "Abebe",
    isCredit: true,
    isFullCredit: false,
    isPartialCredit: true,
  });
});

test("formatSalePaymentSummary and formatSalePaidOwedCompact render paid/owed in EN and AM and omit fully paid sales", () => {
  const tEn = makeT("en");
  const tAm = makeT("am");

  assert.equal(
    formatSalePaymentSummary({ amount: 1000, currency: "ETB" }, tEn),
    null,
  );
  assert.equal(
    formatSalePaymentSummary({ amount: 1000, paid_amount: 1000, currency: "ETB" }, tEn),
    null,
  );
  assert.equal(
    formatSalePaymentSummary(
      { amount: 1000, paid_amount: 600, customer: "Abebe", currency: "ETB" },
      tEn,
    ),
    "Paid 600 ETB · Abebe owes 400 ETB",
  );
  assert.equal(
    formatSalePaymentSummary(
      { amount: 1000, paid_amount: 0, customer: "Abebe", currency: "ETB" },
      tEn,
    ),
    "Paid 0 ETB · Abebe owes 1,000 ETB",
  );
  assert.equal(
    formatSalePaymentSummary(
      { amount: 1000, paid_amount: 600, currency: "ETB" },
      tEn,
    ),
    "Paid 600 ETB · Owed 400 ETB",
  );
  assert.equal(
    formatSalePaidOwedCompact(
      { amount: 1000, paid_amount: 600, customer: "Abebe", currency: "ETB" },
      tEn,
    ),
    "Paid 600 ETB · Owed 400 ETB",
  );

  const amSummary = formatSalePaymentSummary(
    { amount: 1000, paid_amount: 600, customer: "Abebe", currency: "ETB" },
    tAm,
  );
  assert.ok(amSummary && !amSummary.includes("cards.") && !amSummary.includes("{"));
  assert.match(amSummary!, /600 ETB/);
  assert.match(amSummary!, /400 ETB/);
  assert.match(amSummary!, /Abebe/);

  const amCompact = formatSalePaidOwedCompact(
    { amount: 1000, paid_amount: 600, currency: "ETB" },
    tAm,
  );
  assert.ok(amCompact && !amCompact.includes("records.") && !amCompact.includes("{"));
});

test("formatDebtPaymentHeadline and extractDebtPaymentNote format repayments in EN and AM", () => {
  const tEn = makeT("en");
  const tAm = makeT("am");

  assert.equal(
    formatDebtPaymentHeadline({ customer: "Abebe", amount: 400, currency: "ETB" }, tEn),
    "Abebe paid back 400 ETB",
  );
  assert.equal(
    formatDebtPaymentHeadline({ customer: "Hana", amount: 50, currency: "USD" }, tEn),
    "Hana paid back 50 USD",
  );

  const amHeadline = formatDebtPaymentHeadline(
    { customer: "Abebe", amount: 400, currency: "ETB" },
    tAm,
  );
  assert.equal(amHeadline.includes("cards."), false);
  assert.equal(amHeadline.includes("{"), false);
  assert.match(amHeadline, /Abebe/);
  assert.match(amHeadline, /400 ETB/);

  assert.equal(extractDebtPaymentNote({ note: "  for shirts  " }), "for shirts");
  assert.equal(extractDebtPaymentNote({ note: "   " }), null);
  assert.equal(extractDebtPaymentNote({}), null);
});
