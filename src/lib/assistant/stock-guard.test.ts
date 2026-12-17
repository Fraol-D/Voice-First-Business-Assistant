import assert from "node:assert/strict";
import test from "node:test";
import type { DashboardResponse, LowStockItem } from "@/lib/api/types";
import { formatTranslation, type Locale } from "@/lib/i18n";
import {
  applyLocalStockDelta,
  checkSaleOversellWarning,
  extractInventoryStockList,
  findKnownStockItem,
  formatInsufficientStockMessage,
  normalizeStockItemName,
} from "./stock-guard";

function makeT(locale: Locale) {
  return (
    key: string,
    values?: Record<string, string | number | undefined | null>,
  ) => formatTranslation(key, values, locale);
}

test("extractInventoryStockList prefers all_items, merges items, and deduplicates", () => {
  const dashboard: DashboardResponse = {
    sales_today: { amount: 0, currency: "ETB", count: 0 },
    expenses_today: { amount: 0, currency: "ETB", count: 0 },
    customer_debt: { total: 0, currency: "ETB", customers: [] },
    inventory: {
      total_items: 3,
      low_stock_count: 1,
      items: [
        { item: "shirts", quantity: 2, unit: "pcs" },
        { item: "hats", quantity: 1, unit: "pcs" },
      ],
      all_items: [
        { item: "Shirts", quantity: 2, unit: "pcs" },
        { item: "Shoes", quantity: 10, unit: "pairs" },
      ],
    },
    recent_activity: [],
  };

  const stock = extractInventoryStockList(dashboard);
  assert.deepEqual(stock, [
    { item: "Shirts", quantity: 2, unit: "pcs" },
    { item: "Shoes", quantity: 10, unit: "pairs" },
    { item: "hats", quantity: 1, unit: "pcs" },
  ]);
  assert.deepEqual(extractInventoryStockList(null), []);
});

test("checkSaleOversellWarning warns when requested exceeds known stock and ignores untracked or non-sale events", () => {
  const knownStock: LowStockItem[] = [
    { item: "shirts", quantity: 2, unit: "pcs" },
    { item: "leather shoes", quantity: 5, unit: "pairs" },
  ];

  // Requested > available -> warning
  const warn = checkSaleOversellWarning({
    eventType: "sale",
    data: { item: "Shirts", quantity: 5, amount: 2500 },
    knownStock,
  });
  assert.deepEqual(warn, {
    item: "shirts",
    available: 2,
    requested: 5,
    unit: "pcs",
  });

  // Singular/plural variant matches known stock
  const singularWarn = checkSaleOversellWarning({
    eventType: "sale",
    data: { item: "shirt", quantity: 3, amount: 1500 },
    knownStock,
  });
  assert.deepEqual(singularWarn, {
    item: "shirts",
    available: 2,
    requested: 3,
    unit: "pcs",
  });

  // Requested <= available -> no warning
  assert.equal(
    checkSaleOversellWarning({
      eventType: "sale",
      data: { item: "shirts", quantity: 2, amount: 1000 },
      knownStock,
    }),
    null,
  );

  // Untracked item -> never warns
  assert.equal(
    checkSaleOversellWarning({
      eventType: "sale",
      data: { item: "untracked umbrellas", quantity: 100, amount: 50000 },
      knownStock,
    }),
    null,
  );

  // Non-sale events -> never warn
  assert.equal(
    checkSaleOversellWarning({
      eventType: "purchase",
      data: { item: "shirts", quantity: 50, amount: 20000 },
      knownStock,
    }),
    null,
  );
  assert.equal(
    checkSaleOversellWarning({
      eventType: "debt_payment",
      data: { customer: "Abebe", amount: 400 },
      knownStock,
    }),
    null,
  );

  // Edit of existing sale excludes previously saved quantity
  assert.equal(
    checkSaleOversellWarning({
      eventType: "sale",
      data: { item: "shirts", quantity: 4, amount: 2000 },
      knownStock,
      previousQuantityForSameItem: 3, // available becomes 2 + 3 = 5 >= 4
    }),
    null,
  );
  const editWarn = checkSaleOversellWarning({
    eventType: "sale",
    data: { item: "shirts", quantity: 6, amount: 3000 },
    knownStock,
    previousQuantityForSameItem: 3, // available becomes 2 + 3 = 5 < 6
  });
  assert.deepEqual(editWarn, {
    item: "shirts",
    available: 5,
    requested: 6,
    unit: "pcs",
  });
});

test("formatInsufficientStockMessage matches contract wording in EN and localizes cleanly in AM", () => {
  const details = { item: "shirts", available: 2, requested: 5, unit: "pcs" };
  assert.equal(
    formatInsufficientStockMessage(details, makeT("en")),
    "Only 2 shirts in stock, but this sale is for 5.",
  );

  const am = formatInsufficientStockMessage(details, makeT("am"));
  assert.equal(am.includes("stockGuard."), false);
  assert.equal(am.includes("{"), false);
  assert.match(am, /2/);
  assert.match(am, /shirts/);
  assert.match(am, /5/);
});

test("applyLocalStockDelta updates tracked stock for sales, purchases, adjustments, and leaves untracked sales untracked", () => {
  assert.equal(normalizeStockItemName("  Cotton   Shirts "), "cotton shirts");
  const initial: LowStockItem[] = [{ item: "shirts", quantity: 5, unit: "pcs" }];

  const afterSale = applyLocalStockDelta(initial, "sale", { item: "shirts", quantity: 2 });
  assert.equal(findKnownStockItem("shirts", afterSale)?.quantity, 3);

  const afterUndoSale = applyLocalStockDelta(afterSale, "sale", { item: "shirts", quantity: 2 }, -1);
  assert.equal(findKnownStockItem("shirts", afterUndoSale)?.quantity, 5);

  const afterPurchaseNew = applyLocalStockDelta(afterUndoSale, "purchase", {
    item: "jackets",
    quantity: 8,
    unit: "pcs",
  });
  assert.equal(findKnownStockItem("jackets", afterPurchaseNew)?.quantity, 8);

  // Untracked sale does not create a tracked item
  const afterUntrackedSale = applyLocalStockDelta(initial, "sale", {
    item: "hats",
    quantity: 1,
  });
  assert.equal(findKnownStockItem("hats", afterUntrackedSale), null);
});
