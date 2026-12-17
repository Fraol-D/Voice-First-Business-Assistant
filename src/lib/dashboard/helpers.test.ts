import assert from "node:assert/strict";
import test from "node:test";
import {
  formatSecondaryCurrenciesNote,
  resolveInventoryDisplay,
} from "./helpers";

test("resolveInventoryDisplay prefers inventory.all_items when present", () => {
  const result = resolveInventoryDisplay({
    total_items: 3,
    low_stock_count: 1,
    items: [{ item: "cotton shirts", quantity: 2, unit: "pcs" }],
    all_items: [
      { item: "cotton shirts", quantity: 2, unit: "pcs" },
      { item: "Shoes", quantity: 34, unit: "pcs" },
      { item: "Socks", quantity: 25, unit: "pcs" },
    ],
  });

  assert.equal(result.kind, "items");
  if (result.kind === "items") {
    assert.equal(result.items.length, 3);
    assert.equal(result.items[1].item, "Shoes");
  }
});

test("resolveInventoryDisplay shows well-stocked message when total_items > 0, items is empty, and all_items is absent", () => {
  const result = resolveInventoryDisplay({
    total_items: 4,
    low_stock_count: 0,
    items: [],
  });

  assert.equal(result.kind, "all_well_stocked");
  if (result.kind === "all_well_stocked") {
    assert.equal(result.totalItems, 4);
    assert.equal(result.title, "All items are well stocked");
    assert.match(result.subtitle, /4 tracked inventory items/i);
  }

  const single = resolveInventoryDisplay({
    total_items: 1,
    low_stock_count: 0,
    items: [],
  });
  assert.equal(single.kind, "all_well_stocked");
  if (single.kind === "all_well_stocked") {
    assert.match(single.subtitle, /1 tracked inventory item/i);
  }
});

test("resolveInventoryDisplay shows empty state only when total_items is 0 and no items are present", () => {
  const empty = resolveInventoryDisplay({
    total_items: 0,
    low_stock_count: 0,
    items: [],
  });
  assert.equal(empty.kind, "empty");
  if (empty.kind === "empty") {
    assert.equal(empty.title, "No inventory records found");
  }

  const absent = resolveInventoryDisplay(undefined);
  assert.equal(absent.kind, "empty");
});

test("formatSecondaryCurrenciesNote formats mixed currencies and never crashes when absent", () => {
  assert.equal(formatSecondaryCurrenciesNote(undefined, "ETB"), null);
  assert.equal(formatSecondaryCurrenciesNote(null, "ETB"), null);
  assert.equal(formatSecondaryCurrenciesNote({}, "ETB"), null);
  assert.equal(formatSecondaryCurrenciesNote({ ETB: 3000 }, "ETB"), null);
  assert.equal(formatSecondaryCurrenciesNote({ ETB: 3000, USD: 0 }, "ETB"), null);
  assert.equal(
    formatSecondaryCurrenciesNote({ ETB: 3000, USD: 50 }, "ETB"),
    "Also 50 USD",
  );
  assert.equal(
    formatSecondaryCurrenciesNote({ etb: 3000, usd: 50, eur: 25.5 }, "ETB"),
    "Also 50 USD, 25.50 EUR",
  );
  assert.equal(
    formatSecondaryCurrenciesNote({ USD: 120, ETB: 4500 }, "USD"),
    "Also 4,500 ETB",
  );
});
