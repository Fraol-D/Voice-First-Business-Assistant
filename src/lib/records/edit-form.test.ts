import assert from "node:assert/strict";
import test from "node:test";
import {
  createEditFormValues,
  extractRecordAmount,
  extractRecordDate,
  extractRecordSecondaryDetail,
  formatRecordPrimaryLabel,
  formatRecordQuantity,
  validateAndBuildEventData,
} from "./edit-form";
import type { EventRecord } from "@/lib/api/types";

test("createEditFormValues pre-fills fields for each event type", () => {
  const saleValues = createEditFormValues("sale", {
    item: "shirts",
    quantity: 3,
    amount: 900,
    currency: "etb",
    customer: "Hana",
    date: "2026-10-08",
  });
  assert.equal(saleValues.item, "shirts");
  assert.equal(saleValues.quantity, "3");
  assert.equal(saleValues.amount, "900");
  assert.equal(saleValues.currency, "ETB");
  assert.equal(saleValues.customer, "Hana");
  assert.equal(saleValues.date, "2026-10-08");

  const debtValues = createEditFormValues("customer_debt", {
    customer: "Abebe",
    amount: 1200,
    direction: "owed_by_business",
  });
  assert.equal(debtValues.customer, "Abebe");
  assert.equal(debtValues.direction, "owed_by_business");
  assert.equal(debtValues.currency, "ETB");

  const adjValues = createEditFormValues("inventory_adjustment", {
    item: "hats",
    quantity: -2,
    reason: "damaged",
    date: "2026-10-07",
  });
  assert.equal(adjValues.item, "hats");
  assert.equal(adjValues.quantity, "-2");
  assert.equal(adjValues.reason, "damaged");
  assert.equal(adjValues.currency, "");
});

test("validateAndBuildEventData preserves unknown keys and clears removed optional fields without mutating original", () => {
  const original: Record<string, unknown> = {
    item: "cotton shirts",
    quantity: 2,
    amount: 900,
    currency: "ETB",
    customer: "Abebe",
    unit: "pcs",
    custom_source: "voice",
    date: "2026-10-08",
  };

  const formValues = createEditFormValues("sale", original);
  formValues.quantity = "5";
  formValues.amount = "2250";
  formValues.currency = "usd";
  formValues.customer = "   ";
  formValues.date = "";

  const built = validateAndBuildEventData("sale", formValues, original);
  assert.equal(built.ok, true);
  if (built.ok) {
    assert.deepEqual(built.data, {
      item: "cotton shirts",
      quantity: 5,
      amount: 2250,
      currency: "USD",
      unit: "pcs",
      custom_source: "voice",
    });
    assert.equal("customer" in built.data, false);
    assert.equal("date" in built.data, false);
  }
  // Original object must remain untouched
  assert.equal(original.customer, "Abebe");
  assert.equal(original.quantity, 2);
});

test("validateAndBuildEventData builds valid purchase, expense, customer_debt, and inventory_adjustment payloads", () => {
  const purchase = validateAndBuildEventData(
    "purchase",
    {
      ...createEditFormValues("purchase", { unit: "pairs" }),
      item: "shoes",
      quantity: "10",
      amount: "15000",
      currency: "etb",
      supplier: "Merkato",
      date: "2026-10-07",
    },
    { unit: "pairs" },
  );
  assert.equal(purchase.ok, true);
  if (purchase.ok) {
    assert.deepEqual(purchase.data, {
      item: "shoes",
      quantity: 10,
      amount: 15000,
      currency: "ETB",
      supplier: "Merkato",
      date: "2026-10-07",
      unit: "pairs",
    });
  }

  const expense = validateAndBuildEventData(
    "expense",
    {
      ...createEditFormValues("expense", {}),
      description: "Transport",
      category: "logistics",
      amount: "250.5",
      currency: "ETB",
      date: "2026-10-08",
    },
    { receipt_no: "R-12" },
  );
  assert.equal(expense.ok, true);
  if (expense.ok) {
    assert.deepEqual(expense.data, {
      description: "Transport",
      category: "logistics",
      amount: 250.5,
      currency: "ETB",
      date: "2026-10-08",
      receipt_no: "R-12",
    });
  }

  const debt = validateAndBuildEventData(
    "customer_debt",
    {
      ...createEditFormValues("customer_debt", {}),
      customer: "Tigist",
      amount: "500",
      direction: "owed_to_business",
      currency: "ETB",
      date: "2026-10-08",
    },
    {},
  );
  assert.equal(debt.ok, true);
  if (debt.ok) {
    assert.deepEqual(debt.data, {
      customer: "Tigist",
      amount: 500,
      direction: "owed_to_business",
      currency: "ETB",
      date: "2026-10-08",
    });
  }

  const adjNeg = validateAndBuildEventData(
    "inventory_adjustment",
    {
      ...createEditFormValues("inventory_adjustment", {}),
      item: "shirts",
      quantity: "-3",
      reason: "damaged",
      date: "2026-10-08",
    },
    { unit: "pcs" },
  );
  assert.equal(adjNeg.ok, true);
  if (adjNeg.ok) {
    assert.deepEqual(adjNeg.data, {
      item: "shirts",
      quantity: -3,
      reason: "damaged",
      date: "2026-10-08",
      unit: "pcs",
    });
  }
});

test("validateAndBuildEventData rejects empty fields, Infinity, negative/zero numbers, bad currency, and bad date", () => {
  const baseSale = createEditFormValues("sale", {
    item: "shirts",
    quantity: 3,
    amount: 900,
    currency: "ETB",
    date: "2026-10-08",
  });

  // Empty item
  const emptyItem = validateAndBuildEventData("sale", { ...baseSale, item: "   " }, {});
  assert.equal(emptyItem.ok, false);
  if (!emptyItem.ok) assert.equal(emptyItem.error.field, "item");

  // Infinity / -Infinity / NaN / negative / zero quantity
  for (const badQty of ["", "0", "-2", "Infinity", "-Infinity", "NaN", "abc"]) {
    const res = validateAndBuildEventData("sale", { ...baseSale, quantity: badQty }, {});
    assert.equal(res.ok, false, `Expected failure for sale quantity=${badQty}`);
    if (!res.ok) assert.equal(res.error.field, "quantity");
  }

  // Infinity / negative / zero amount
  for (const badAmount of ["", "0", "-100", "Infinity", "-Infinity", "NaN"]) {
    const res = validateAndBuildEventData("sale", { ...baseSale, amount: badAmount }, {});
    assert.equal(res.ok, false, `Expected failure for sale amount=${badAmount}`);
    if (!res.ok) assert.equal(res.error.field, "amount");
  }

  // Invalid 3-letter currency
  for (const badCurrency of ["", "ET", "ETBB", "123", "E$B"]) {
    const res = validateAndBuildEventData(
      "sale",
      { ...baseSale, currency: badCurrency },
      {},
    );
    assert.equal(res.ok, false, `Expected failure for currency=${badCurrency}`);
    if (!res.ok) assert.equal(res.error.field, "currency");
  }

  // Invalid date
  const badDate = validateAndBuildEventData(
    "sale",
    { ...baseSale, date: "2026-02-30" },
    {},
  );
  assert.equal(badDate.ok, false);
  if (!badDate.ok) assert.equal(badDate.error.field, "date");

  // Inventory adjustment rejects 0, Infinity, and empty reason
  const baseAdj = createEditFormValues("inventory_adjustment", {
    item: "shirts",
    quantity: -2,
    reason: "damaged",
  });
  for (const badQty of ["", "0", "Infinity", "-Infinity"]) {
    const res = validateAndBuildEventData(
      "inventory_adjustment",
      { ...baseAdj, quantity: badQty },
      {},
    );
    assert.equal(res.ok, false, `Expected failure for adjustment quantity=${badQty}`);
  }
  const emptyReason = validateAndBuildEventData(
    "inventory_adjustment",
    { ...baseAdj, reason: "  " },
    {},
  );
  assert.equal(emptyReason.ok, false);
  if (!emptyReason.ok) assert.equal(emptyReason.error.field, "reason");

  // Customer debt rejects invalid direction
  const badDirection = validateAndBuildEventData(
    "customer_debt",
    {
      ...createEditFormValues("customer_debt", {
        customer: "Hana",
        amount: 500,
        currency: "ETB",
      }),
      direction: "unknown",
    },
    {},
  );
  assert.equal(badDirection.ok, false);
  if (!badDirection.ok) assert.equal(badDirection.error.field, "direction");
});

test("record display helpers extract primary label, secondary detail, quantity, amount, and date", () => {
  const saleRecord: EventRecord = {
    id: "evt_1",
    event_type: "sale",
    data: {
      item: "shirts",
      quantity: 3,
      unit: "pcs",
      amount: 900,
      currency: "ETB",
      customer: "Hana",
      date: "2026-10-08",
    },
    created_at: "2026-10-08T10:00:00Z",
  };
  assert.equal(formatRecordPrimaryLabel(saleRecord), "shirts");
  assert.deepEqual(extractRecordSecondaryDetail(saleRecord), {
    kind: "customer",
    value: "Hana",
  });
  assert.equal(formatRecordQuantity(saleRecord), "3 pcs");
  assert.deepEqual(extractRecordAmount(saleRecord), { amount: 900, currency: "ETB" });
  assert.equal(extractRecordDate(saleRecord), "2026-10-08");

  const adjRecord: EventRecord = {
    id: "evt_2",
    event_type: "inventory_adjustment",
    data: { item: "shoes", quantity: 5, reason: "recount" },
    created_at: "2026-10-07T09:00:00Z",
  };
  assert.equal(formatRecordQuantity(adjRecord), "+5");
  assert.equal(extractRecordAmount(adjRecord), null);
  assert.equal(extractRecordDate(adjRecord), "2026-10-07");

  const repaymentRecord: EventRecord = {
    id: "evt_3",
    event_type: "debt_payment",
    data: {
      customer: "Abebe",
      amount: 400,
      currency: "ETB",
      note: "for shirts",
      date: "2026-10-09",
    },
    created_at: "2026-10-09T11:00:00Z",
  };
  assert.equal(formatRecordPrimaryLabel(repaymentRecord), "Abebe");
  assert.deepEqual(extractRecordSecondaryDetail(repaymentRecord), {
    kind: "note",
    value: "for shirts",
  });
  assert.deepEqual(extractRecordAmount(repaymentRecord), {
    amount: 400,
    currency: "ETB",
  });
  assert.equal(extractRecordDate(repaymentRecord), "2026-10-09");
});

test("validateAndBuildEventData validates sale paid_amount credit rules and debt_payment edits", () => {
  // Credit sale with valid paid_amount and customer
  const creditSale = validateAndBuildEventData(
    "sale",
    {
      ...createEditFormValues("sale", {
        item: "shirts",
        quantity: 2,
        amount: 1000,
        currency: "ETB",
        customer: "Abebe",
        paid_amount: 600,
      }),
    },
    {},
  );
  assert.equal(creditSale.ok, true);
  if (creditSale.ok) {
    assert.equal(creditSale.data.paid_amount, 600);
    assert.equal(creditSale.data.customer, "Abebe");
  }

  // Full credit (paid_amount = 0) with customer succeeds
  const fullCredit = validateAndBuildEventData(
    "sale",
    {
      ...createEditFormValues("sale", {
        item: "shirts",
        quantity: 2,
        amount: 1000,
        currency: "ETB",
        customer: "Abebe",
        paid_amount: 0,
      }),
    },
    {},
  );
  assert.equal(fullCredit.ok, true);
  if (fullCredit.ok) {
    assert.equal(fullCredit.data.paid_amount, 0);
  }

  // Owed > 0 without customer fails on customer
  const missingCustomer = validateAndBuildEventData(
    "sale",
    {
      ...createEditFormValues("sale", {
        item: "shirts",
        quantity: 2,
        amount: 1000,
        currency: "ETB",
      }),
      paid_amount: "600",
      customer: "   ",
    },
    {},
  );
  assert.equal(missingCustomer.ok, false);
  if (!missingCustomer.ok) {
    assert.equal(missingCustomer.error.field, "customer");
    assert.equal(
      missingCustomer.error.messageKey,
      "records.validation.customerRequiredForCredit",
    );
  }

  // Negative paid_amount fails on paid_amount
  const negativePaid = validateAndBuildEventData(
    "sale",
    {
      ...createEditFormValues("sale", {
        item: "shirts",
        quantity: 2,
        amount: 1000,
        currency: "ETB",
        customer: "Abebe",
      }),
      paid_amount: "-10",
    },
    {},
  );
  assert.equal(negativePaid.ok, false);
  if (!negativePaid.ok) assert.equal(negativePaid.error.field, "paid_amount");

  // paid_amount > amount fails on paid_amount
  const overPaid = validateAndBuildEventData(
    "sale",
    {
      ...createEditFormValues("sale", {
        item: "shirts",
        quantity: 2,
        amount: 1000,
        currency: "ETB",
        customer: "Abebe",
      }),
      paid_amount: "1200",
    },
    {},
  );
  assert.equal(overPaid.ok, false);
  if (!overPaid.ok) assert.equal(overPaid.error.field, "paid_amount");

  // Blank paid_amount clears previous paid_amount (back to fully paid)
  const clearedPaid = validateAndBuildEventData(
    "sale",
    {
      ...createEditFormValues("sale", {
        item: "shirts",
        quantity: 2,
        amount: 1000,
        currency: "ETB",
        paid_amount: 600,
        customer: "Abebe",
      }),
      paid_amount: "",
    },
    { paid_amount: 600 },
  );
  assert.equal(clearedPaid.ok, true);
  if (clearedPaid.ok) {
    assert.equal("paid_amount" in clearedPaid.data, false);
  }

  // debt_payment valid edit with note and date
  const repayValues = createEditFormValues("debt_payment", {
    customer: "Abebe",
    amount: 400,
    currency: "etb",
    note: "partial settlement",
    date: "2026-10-09",
  });
  assert.equal(repayValues.customer, "Abebe");
  assert.equal(repayValues.note, "partial settlement");

  const builtRepay = validateAndBuildEventData("debt_payment", repayValues, {});
  assert.equal(builtRepay.ok, true);
  if (builtRepay.ok) {
    assert.deepEqual(builtRepay.data, {
      customer: "Abebe",
      amount: 400,
      currency: "ETB",
      note: "partial settlement",
      date: "2026-10-09",
    });
  }

  // debt_payment rejects empty customer or non-positive amount
  const noCustRepay = validateAndBuildEventData(
    "debt_payment",
    { ...repayValues, customer: "  " },
    {},
  );
  assert.equal(noCustRepay.ok, false);
  if (!noCustRepay.ok) assert.equal(noCustRepay.error.field, "customer");

  const zeroAmtRepay = validateAndBuildEventData(
    "debt_payment",
    { ...repayValues, amount: "0" },
    {},
  );
  assert.equal(zeroAmtRepay.ok, false);
  if (!zeroAmtRepay.ok) assert.equal(zeroAmtRepay.error.field, "amount");
});

test("sale_return edit form, decimal prices, zero-quantity rejection, and Addis business date fallback", () => {
  // Missing currency defaults to ETB in createEditFormValues
  const returnValues = createEditFormValues("sale_return", {
    item: "cotton shirts",
    quantity: 2,
    amount: 450.75,
    customer: "Hana",
    date: "2026-12-18",
  });
  assert.equal(returnValues.item, "cotton shirts");
  assert.equal(returnValues.quantity, "2");
  assert.equal(returnValues.amount, "450.75");
  assert.equal(returnValues.currency, "ETB");
  assert.equal(returnValues.customer, "Hana");
  assert.equal(returnValues.date, "2026-12-18");

  // Valid sale_return edit with decimal amount and unknown keys preserved
  const builtReturn = validateAndBuildEventData(
    "sale_return",
    {
      ...returnValues,
      quantity: "1.5",
      amount: "337.50",
      currency: "etb",
    },
    { unit: "pcs" },
  );
  assert.equal(builtReturn.ok, true);
  if (builtReturn.ok) {
    assert.deepEqual(builtReturn.data, {
      item: "cotton shirts",
      quantity: 1.5,
      amount: 337.5,
      currency: "ETB",
      customer: "Hana",
      date: "2026-12-18",
      unit: "pcs",
    });
  }

  // Clearing optional customer deletes it cleanly
  const clearedCustomer = validateAndBuildEventData(
    "sale_return",
    { ...returnValues, customer: "   " },
    { customer: "Hana" },
  );
  assert.equal(clearedCustomer.ok, true);
  if (clearedCustomer.ok) {
    assert.equal("customer" in clearedCustomer.data, false);
  }

  // Zero-quantity rejection with clear validation errors across sale, purchase, sale_return, inventory_adjustment
  for (const type of ["sale", "purchase", "sale_return"] as const) {
    const base = createEditFormValues(type, {
      item: "shoes",
      quantity: 1,
      amount: 500,
      currency: "ETB",
    });
    for (const zeroQty of ["0", "0.0", "-0"]) {
      const res = validateAndBuildEventData(type, { ...base, quantity: zeroQty }, {});
      assert.equal(res.ok, false, `Expected ${type} to reject quantity=${zeroQty}`);
      if (!res.ok) {
        assert.equal(res.error.field, "quantity");
        assert.equal(res.error.messageKey, "validation.enterQuantity");
      }
    }
  }

  const baseAdj = createEditFormValues("inventory_adjustment", {
    item: "shoes",
    quantity: -1,
    reason: "damaged",
  });
  for (const zeroQty of ["0", "0.0", "-0"]) {
    const res = validateAndBuildEventData(
      "inventory_adjustment",
      { ...baseAdj, quantity: zeroQty },
      {},
    );
    assert.equal(res.ok, false, `Expected inventory_adjustment to reject quantity=${zeroQty}`);
    if (!res.ok) {
      assert.equal(res.error.field, "quantity");
      assert.equal(res.error.messageKey, "validation.enterAdjustmentQuantity");
    }
  }

  // Display helpers for sale_return and midnight UTC+3 created_at fallback
  const returnRecord: EventRecord = {
    id: "evt_ret_midnight",
    event_type: "sale_return",
    data: {
      item: "cotton shirts",
      quantity: 2,
      unit: "pcs",
      amount: 450.5,
      customer: "Hana",
    },
    created_at: "2026-12-17T22:30:00Z", // 2026-12-18 01:30:00 in Africa/Addis_Ababa
  };
  assert.equal(formatRecordPrimaryLabel(returnRecord), "cotton shirts");
  assert.deepEqual(extractRecordSecondaryDetail(returnRecord), {
    kind: "customer",
    value: "Hana",
  });
  assert.equal(formatRecordQuantity(returnRecord), "2 pcs");
  assert.deepEqual(extractRecordAmount(returnRecord), {
    amount: 450.5,
    currency: "ETB",
  });
  assert.equal(extractRecordDate(returnRecord), "2026-12-18");
});
