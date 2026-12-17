import assert from "node:assert/strict";
import test from "node:test";
import {
  doesItemMatchText,
  isWithinEditDistanceOne,
  MAX_PRUNED_KNOWN_ITEMS,
  selectRelevantKnownItems,
} from "./item-context";
import {
  buildInterpretationContext,
  extractDashboardInventoryTotal,
  prepareInterpretationRequest,
  type PendingClarification,
} from "./clarification";

test("selectRelevantKnownItems matches case, singular/plural, prefix, and small typo variants", () => {
  const catalog = ["Shoes", "Socks", "Shirts", "Hats", "Jackets", "Scarves"];

  assert.equal(doesItemMatchText("Shoes", "I sold 5 shoes"), true);
  assert.equal(doesItemMatchText("Shoes", "I sold 1 shoe"), true);
  assert.equal(doesItemMatchText("Shoes", "I sold 2 Shoes"), true);
  assert.equal(doesItemMatchText("Shoes", "I sold 5 shoos"), true);
  assert.equal(doesItemMatchText("Shoes", "I sold 5 shose"), true);
  assert.equal(doesItemMatchText("Shoes", "I sold 5 sho"), true);
  assert.equal(doesItemMatchText("Scarves", "I sold 2 scarf"), true);
  assert.equal(isWithinEditDistanceOne("shoe", "shoo"), true);
  assert.equal(isWithinEditDistanceOne("shoe", "sock"), false);

  for (const text of [
    "I sold 3 shoes for 9000 birr",
    "I sold 1 shoe for 3000 birr",
    "I sold 2 Shoes today",
    "I sold 4 shoos for 12000 birr",
  ]) {
    const selected = selectRelevantKnownItems({
      knownItems: catalog,
      messageText: text,
    });
    assert.deepEqual(selected.knownItems, ["Shoes"], text);
    assert.equal(selected.knownItemsTotal, catalog.length, text);
  }
});

test("selectRelevantKnownItems excludes unrelated items and avoids stopword fuzzy false positives", () => {
  const catalog = [
    "Shoes",
    "Socks",
    "Gold",
    "Peach",
    "Bird",
    "Milk",
    "Bread",
    "Sugar",
  ];

  const selected = selectRelevantKnownItems({
    knownItems: catalog,
    messageText: "I sold 5 shoes for 3000 birr each today",
  });

  assert.deepEqual(selected.knownItems, ["Shoes"]);
  assert.equal(selected.knownItemsTotal, 8);

  const noneMatched = selectRelevantKnownItems({
    knownItems: catalog,
    messageText: "How much did I spend on rent today?",
  });
  assert.deepEqual(noneMatched.knownItems, []);
  assert.equal(noneMatched.knownItemsTotal, 8);
});

test("selectRelevantKnownItems always includes the sole item for a single-item shop", () => {
  const selected = selectRelevantKnownItems({
    knownItems: ["Shoes"],
    messageText: "I sold 5 pair each 6,000 birr",
  });

  assert.deepEqual(selected.knownItems, ["Shoes"]);
  assert.equal(selected.knownItemsTotal, 1);

  // If the shop actually has more items in stock (knownItemsTotal > 1), do not trigger single-item fallback
  const partialList = selectRelevantKnownItems({
    knownItems: ["Shoes"],
    knownItemsTotal: 15,
    messageText: "I sold 5 pair each 6,000 birr",
  });
  assert.deepEqual(partialList.knownItems, []);
  assert.equal(partialList.knownItemsTotal, 15);
});

test("selectRelevantKnownItems caps matched items at 20 and prioritizes stronger matches", () => {
  const catalog: string[] = [];
  for (let i = 1; i <= 30; i += 1) {
    catalog.push(`Shoe Style ${i}`);
  }
  catalog.push("Shoes");
  catalog.push("Unrelated Hat");

  const selected = selectRelevantKnownItems({
    knownItems: catalog,
    messageText: "I sold 2 shoes today",
  });

  assert.equal(MAX_PRUNED_KNOWN_ITEMS, 20);
  assert.equal(selected.knownItems.length, 20);
  assert.equal(selected.knownItems.includes("Unrelated Hat"), false);
  assert.equal(selected.knownItems.includes("Shoes"), true);
  assert.equal(selected.knownItemsTotal, 32);
});

test("selectRelevantKnownItems and buildInterpretationContext omit known_items when empty and send known_items_total when known", () => {
  const emptyUnknown = selectRelevantKnownItems({
    knownItems: [],
    messageText: "I sold 5 shoes",
  });
  assert.deepEqual(emptyUnknown.knownItems, []);
  assert.equal(emptyUnknown.knownItemsTotal, undefined);

  assert.equal(
    buildInterpretationContext(null, { knownItems: [], recentItems: [] }, "Hello"),
    null,
  );

  // Shop has 2 items, none match message -> known_items omitted, known_items_total & recent_items sent
  const noMatchContext = prepareInterpretationRequest(
    null,
    "I sold 5 pair each 6,000 birr",
    {
      knownItems: ["Shoes", "Socks"],
      recentItems: ["Shoes"],
    },
  );
  assert.deepEqual(noMatchContext.context, {
    known_items_total: 2,
    recent_items: ["Shoes"],
  });
  assert.equal("known_items" in (noMatchContext.context ?? {}), false);

  // Explicit knownItemsTotal (e.g. from dashboard with >200 items or 0 items) is forwarded
  const explicitZero = buildInterpretationContext(
    null,
    { knownItems: [], knownItemsTotal: 0, recentItems: [] },
    "Hello",
  );
  assert.deepEqual(explicitZero, { known_items_total: 0 });

  assert.equal(
    extractDashboardInventoryTotal({
      sales_today: { amount: 0, currency: "ETB", count: 0 },
      expenses_today: { amount: 0, currency: "ETB", count: 0 },
      customer_debt: { total: 0, currency: "ETB", customers: [] },
      inventory: {
        total_items: 250,
        low_stock_count: 1,
        items: [{ item: "Shoes", quantity: 2, unit: "pcs" }],
      },
      recent_activity: [],
    }),
    250,
  );
});

test("follow-up clarification turns preserve pending which-item options and original statement items in context", () => {
  const catalog = ["Shoes", "Socks", "Hats", "Jackets", "Scarves", "Belts"];

  // Pending which-item clarification: even an indirect reply keeps the pending options in known_items
  const whichItemPending: PendingClarification = {
    originalText: "I sold 5 pair each 6,000 birr",
    question: "Which item did you sell: Shoes or Socks?",
    missingFields: ["item"],
    priorAnswers: [],
    options: ["Shoes", "Socks"],
  };

  const followUp = prepareInterpretationRequest(whichItemPending, "the first one", {
    knownItems: catalog,
    recentItems: ["Shoes"],
  });
  assert.equal(followUp.continues, whichItemPending);
  assert.deepEqual(followUp.context?.known_items, ["Shoes", "Socks"]);
  assert.equal(followUp.context?.known_items_total, catalog.length);
  assert.deepEqual(followUp.context?.recent_items, ["Shoes"]);

  // Pending amount_scope clarification: options ("Total", "Each") do not pollute known_items,
  // while the item mentioned in originalText ("Shoes") stays in known_items.
  const scopePending: PendingClarification = {
    originalText: "I sold 30 shoes for 3000 birr",
    question: "Is 3000 birr the total or per shoe?",
    missingFields: ["amount_scope"],
    priorAnswers: [],
    options: ["Total", "Each"],
  };

  const scopeFollowUp = prepareInterpretationRequest(scopePending, "Each", {
    knownItems: catalog,
    recentItems: ["Socks"],
  });
  assert.equal(scopeFollowUp.continues, scopePending);
  assert.deepEqual(scopeFollowUp.context?.known_items, ["Shoes"]);
  assert.equal(scopeFollowUp.context?.known_items_total, catalog.length);
  assert.deepEqual(scopeFollowUp.context?.recent_items, ["Socks"]);
});
