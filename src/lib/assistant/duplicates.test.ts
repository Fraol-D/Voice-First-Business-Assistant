import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { CreateEventRequest, EventRecord } from "@/lib/api/types";
import { confirmRecordedEvent } from "@/lib/assistant/clarification";
import { formatTranslation, type Locale } from "@/lib/i18n";
import {
  areNormalizedItemsEqual,
  computeDuplicateMinutesAgo,
  decideDuplicateBeforeSave,
  findRecentDuplicate,
  formatBusinessDate,
  formatDuplicateWarningMessage,
  formatLocalDate,
  type EventListItemLike,
} from "./duplicates";

function makeT(locale: Locale) {
  return (
    key: string,
    values?: Record<string, string | number | undefined | null>,
  ) => formatTranslation(key, values, locale);
}

const NOW = new Date("2026-12-17T11:30:00Z"); // 2026-12-17 14:30:00 Africa/Addis_Ababa
const TODAY = formatBusinessDate(NOW);
const YESTERDAY = formatBusinessDate(new Date("2026-12-16T11:30:00Z"));

function minutesBeforeNow(minutes: number, extraSeconds = 0): string {
  return new Date(NOW.getTime() - (minutes * 60 + extraSeconds) * 1000).toISOString();
}

test("findRecentDuplicate matches active duplicate within window and defaults currency and local date", () => {
  const saved: EventRecord = {
    id: "evt_sale_1",
    event_type: "sale",
    data: {
      item: "blue shirts",
      quantity: 2,
      amount: 1000,
      currency: "ETB",
      date: TODAY,
    },
    created_at: minutesBeforeNow(3),
  };

  const match = findRecentDuplicate(
    {
      event_type: "sale",
      data: {
        item: "blue shirts",
        quantity: 2,
        amount: 1000,
      },
    },
    [saved],
    NOW,
  );

  assert.strictEqual(match, saved);

  // Also matches when saved event omits data.date (falls back to created_at local date)
  const savedWithoutDate: EventRecord = {
    id: "evt_sale_nodate",
    event_type: "sale",
    data: {
      item: "blue shirts",
      quantity: 2,
      amount: 1000,
      currency: "birr",
    },
    created_at: minutesBeforeNow(2),
  };

  const matchNoDate = findRecentDuplicate(
    {
      event_type: "sale",
      data: { item: "blue shirts", quantity: 2, amount: 1000 },
    },
    [savedWithoutDate],
    NOW,
  );
  assert.strictEqual(matchNoDate, savedWithoutDate);
});

test("findRecentDuplicate rejects different quantity, amount, item, currency, or date", () => {
  const saved: EventRecord = {
    id: "evt_sale_1",
    event_type: "sale",
    data: {
      item: "blue shirts",
      quantity: 2,
      amount: 1000,
      currency: "ETB",
      date: TODAY,
    },
    created_at: minutesBeforeNow(2),
  };

  // Different quantity
  assert.equal(
    findRecentDuplicate(
      {
        event_type: "sale",
        data: { item: "blue shirts", quantity: 3, amount: 1000, currency: "ETB" },
      },
      [saved],
      NOW,
    ),
    null,
  );

  // Different amount
  assert.equal(
    findRecentDuplicate(
      {
        event_type: "sale",
        data: { item: "blue shirts", quantity: 2, amount: 1200, currency: "ETB" },
      },
      [saved],
      NOW,
    ),
    null,
  );

  // Different item
  assert.equal(
    findRecentDuplicate(
      {
        event_type: "sale",
        data: { item: "red shirts", quantity: 2, amount: 1000, currency: "ETB" },
      },
      [saved],
      NOW,
    ),
    null,
  );

  // Different currency
  assert.equal(
    findRecentDuplicate(
      {
        event_type: "sale",
        data: { item: "blue shirts", quantity: 2, amount: 1000, currency: "USD" },
      },
      [saved],
      NOW,
    ),
    null,
  );

  // Different date
  assert.equal(
    findRecentDuplicate(
      {
        event_type: "sale",
        data: {
          item: "blue shirts",
          quantity: 2,
          amount: 1000,
          currency: "ETB",
          date: YESTERDAY,
        },
      },
      [saved],
      NOW,
    ),
    null,
  );
});

test("findRecentDuplicate enforces time window and ignores soft-deleted rows", () => {
  const candidate = {
    event_type: "sale" as const,
    data: { item: "blue shirts", quantity: 2, amount: 1000, currency: "ETB" },
  };

  // Outside 10-minute window (10m 1s ago)
  const expired: EventRecord = {
    id: "evt_old",
    event_type: "sale",
    data: { item: "blue shirts", quantity: 2, amount: 1000, currency: "ETB", date: TODAY },
    created_at: minutesBeforeNow(10, 1),
  };
  assert.equal(findRecentDuplicate(candidate, [expired], NOW, 10), null);

  // Exactly on boundary (10m 0s ago) -> within window
  const boundary: EventRecord = {
    id: "evt_boundary",
    event_type: "sale",
    data: { item: "blue shirts", quantity: 2, amount: 1000, currency: "ETB", date: TODAY },
    created_at: minutesBeforeNow(10, 0),
  };
  assert.strictEqual(findRecentDuplicate(candidate, [boundary], NOW, 10), boundary);

  // Future timestamp -> not before now
  const future: EventRecord = {
    id: "evt_future",
    event_type: "sale",
    data: { item: "blue shirts", quantity: 2, amount: 1000, currency: "ETB", date: TODAY },
    created_at: new Date(NOW.getTime() + 60_000).toISOString(),
  };
  assert.equal(findRecentDuplicate(candidate, [future], NOW, 10), null);

  // Soft-deleted via deleted_at or is_deleted -> ignored
  const softDeleted: EventListItemLike[] = [
    {
      id: "evt_del_1",
      event_type: "sale",
      data: { item: "blue shirts", quantity: 2, amount: 1000, currency: "ETB", date: TODAY },
      created_at: minutesBeforeNow(1),
      deleted_at: minutesBeforeNow(0, 30),
    },
    {
      id: "evt_del_2",
      event_type: "sale",
      data: { item: "blue shirts", quantity: 2, amount: 1000, currency: "ETB", date: TODAY },
      created_at: minutesBeforeNow(1),
      is_deleted: true,
    },
  ];
  assert.equal(findRecentDuplicate(candidate, softDeleted, NOW, 10), null);
});

test("findRecentDuplicate normalizes item case, whitespace, and singular/plural variants", () => {
  assert.equal(areNormalizedItemsEqual("  Blue   Shirts ", "blue shirt"), true);
  assert.equal(areNormalizedItemsEqual("Gift Boxes", "gift box"), true);
  assert.equal(areNormalizedItemsEqual("Wool Scarves", "wool scarf"), true);
  assert.equal(areNormalizedItemsEqual("Berries", "berry"), true);
  assert.equal(areNormalizedItemsEqual("blue shirts", "red shirts"), false);

  const saved: EventRecord = {
    id: "evt_plural",
    event_type: "sale",
    data: {
      item: "  Blue   Shirts ",
      quantity: 2,
      amount: 1000,
      currency: "ETB",
      date: TODAY,
    },
    created_at: minutesBeforeNow(4),
  };

  const match = findRecentDuplicate(
    {
      event_type: "sale",
      data: { item: "blue shirt", quantity: 2, amount: 1000 },
    },
    [saved],
    NOW,
  );
  assert.strictEqual(match, saved);
});

test("findRecentDuplicate compares customer, debt direction, and expense description/category", () => {
  // Both empty/null customer on sale -> match
  const saleNoCustomer: EventRecord = {
    id: "evt_sale_anon",
    event_type: "sale",
    data: { item: "shoes", quantity: 1, amount: 500, customer: null, date: TODAY },
    created_at: minutesBeforeNow(2),
  };
  assert.strictEqual(
    findRecentDuplicate(
      { event_type: "sale", data: { item: "shoe", quantity: 1, amount: 500, customer: "  " } },
      [saleNoCustomer],
      NOW,
    ),
    saleNoCustomer,
  );

  // Named vs anonymous customer -> no match
  assert.equal(
    findRecentDuplicate(
      { event_type: "sale", data: { item: "shoe", quantity: 1, amount: 500, customer: "Hana" } },
      [saleNoCustomer],
      NOW,
    ),
    null,
  );

  // customer_debt compares normalized customer + direction + amount + date
  const debtSaved: EventRecord = {
    id: "evt_debt_1",
    event_type: "customer_debt",
    data: {
      customer: "  Abebe  Kebede ",
      amount: 1200,
      currency: "ETB",
      direction: "owed_to_business",
      date: TODAY,
    },
    created_at: minutesBeforeNow(5),
  };
  assert.strictEqual(
    findRecentDuplicate(
      {
        event_type: "customer_debt",
        data: {
          customer: "abebe kebede",
          amount: 1200,
          direction: "owed_to_business",
        },
      },
      [debtSaved],
      NOW,
    ),
    debtSaved,
  );
  assert.equal(
    findRecentDuplicate(
      {
        event_type: "customer_debt",
        data: {
          customer: "abebe kebede",
          amount: 1200,
          direction: "owed_by_business",
        },
      },
      [debtSaved],
      NOW,
    ),
    null,
  );

  // expense compares description + category + amount + date
  const expenseSaved: EventRecord = {
    id: "evt_exp_1",
    event_type: "expense",
    data: {
      description: "Shop Transport",
      category: "Logistics",
      amount: 250,
      currency: "ETB",
      date: TODAY,
    },
    created_at: minutesBeforeNow(1),
  };
  assert.strictEqual(
    findRecentDuplicate(
      {
        event_type: "expense",
        data: {
          description: "  shop   transport ",
          category: "logistics",
          amount: 250,
        },
      },
      [expenseSaved],
      NOW,
    ),
    expenseSaved,
  );
  assert.equal(
    findRecentDuplicate(
      {
        event_type: "expense",
        data: {
          description: "shop transport",
          category: "personal",
          amount: 250,
        },
      },
      [expenseSaved],
      NOW,
    ),
    null,
  );
});

test("findRecentDuplicate safely ignores malformed rows and still finds valid duplicates", () => {
  const validSaved: EventRecord = {
    id: "evt_valid",
    event_type: "sale",
    data: { item: "scarves", quantity: 3, amount: 900, currency: "ETB", date: TODAY },
    created_at: minutesBeforeNow(2),
  };

  const mixedRows: unknown[] = [
    null,
    undefined,
    "corrupt-string",
    42,
    {},
    { id: "bad_type", event_type: 123, data: {}, created_at: minutesBeforeNow(1) },
    { id: "bad_data", event_type: "sale", data: "not-an-object", created_at: minutesBeforeNow(1) },
    { id: "bad_ts", event_type: "sale", data: { item: "scarves", quantity: 3, amount: 900 }, created_at: "not-a-timestamp" },
    { id: "bad_date", event_type: "sale", data: { item: "scarves", quantity: 3, amount: 900, date: "2026-02-30" }, created_at: minutesBeforeNow(1) },
    { id: "missing_qty", event_type: "sale", data: { item: "scarves", amount: 900 }, created_at: minutesBeforeNow(1) },
    validSaved,
  ];

  const found = findRecentDuplicate(
    { event_type: "sale", data: { item: "scarf", quantity: 3, amount: 900 } },
    mixedRows as EventListItemLike[],
    NOW,
  );
  assert.strictEqual(found, validSaved);
});

test("decideDuplicateBeforeSave warns on duplicate, saves on non-duplicate, saves on fetch error/timeout, and skips re-check on Save again", async () => {
  const candidate = {
    event_type: "sale" as const,
    data: { item: "blue shirts", quantity: 2, amount: 1000, currency: "ETB" },
  };
  const savedDuplicate: EventRecord = {
    id: "evt_dup_1",
    event_type: "sale",
    data: { item: "Blue Shirt", quantity: 2, amount: 1000, currency: "ETB", date: TODAY },
    created_at: minutesBeforeNow(3, 20),
  };

  // 1. Duplicate found -> warn (and compute elapsed minutes)
  let fetchCalls = 0;
  const warnDecision = await decideDuplicateBeforeSave({
    candidate,
    now: NOW,
    fetchRecentEvents: async () => {
      fetchCalls += 1;
      return { ok: true, data: { items: [savedDuplicate] } };
    },
  });
  assert.equal(fetchCalls, 1);
  assert.equal(warnDecision.action, "warn");
  if (warnDecision.action === "warn") {
    assert.strictEqual(warnDecision.duplicate, savedDuplicate);
    assert.equal(warnDecision.minutesAgo, 3);
  }

  // 2. No duplicate -> save
  const saveDecision = await decideDuplicateBeforeSave({
    candidate,
    now: NOW,
    fetchRecentEvents: async () => ({
      ok: true,
      data: {
        items: [
          {
            id: "evt_other",
            event_type: "sale",
            data: { item: "red shirts", quantity: 2, amount: 1000, currency: "ETB", date: TODAY },
            created_at: minutesBeforeNow(2),
          },
        ],
      },
    }),
  });
  assert.deepEqual(saveDecision, { action: "save" });

  // 3a. Fetch failure (ApiFailure) -> never block saving
  const failedFetchDecision = await decideDuplicateBeforeSave({
    candidate,
    now: NOW,
    fetchRecentEvents: async () => ({ ok: false }),
  });
  assert.deepEqual(failedFetchDecision, { action: "save" });

  // 3b. Fetch throws -> never block saving
  const thrownFetchDecision = await decideDuplicateBeforeSave({
    candidate,
    now: NOW,
    fetchRecentEvents: async () => {
      throw new Error("network down");
    },
  });
  assert.deepEqual(thrownFetchDecision, { action: "save" });

  // 3c. Fetch times out -> aborts signal and saves normally
  let aborted = false;
  const timedOutDecision = await decideDuplicateBeforeSave({
    candidate,
    now: NOW,
    timeoutMs: 25,
    fetchRecentEvents: async (opts) =>
      new Promise((resolve) => {
        opts?.signal?.addEventListener("abort", () => {
          aborted = true;
          resolve({ ok: false });
        });
      }),
  });
  assert.equal(aborted, true);
  assert.deepEqual(timedOutDecision, { action: "save" });

  // 4. "Save again" (bypassDuplicateCheck: true) -> saves without re-checking and keeps idempotency key + body intact
  let recheckCalls = 0;
  const saveAgainDecision = await decideDuplicateBeforeSave({
    candidate,
    now: NOW,
    bypassDuplicateCheck: true,
    fetchRecentEvents: async () => {
      recheckCalls += 1;
      return { ok: true, data: { items: [savedDuplicate] } };
    },
  });
  assert.equal(recheckCalls, 0);
  assert.deepEqual(saveAgainDecision, { action: "save" });

  const request: CreateEventRequest = {
    business_id: "biz_1",
    language: "en",
    event_type: "sale",
    data: { item: "blue shirts", quantity: 2, amount: 1000, currency: "ETB" },
  };
  const posted: Array<{ request: CreateEventRequest; key?: string }> = [];
  await confirmRecordedEvent(
    request,
    async (req, _headers, opts) => {
      posted.push({ request: req, key: opts?.idempotencyKey });
      return { ok: true };
    },
    "card-existing-idem-key",
  );
  assert.equal(posted.length, 1);
  assert.equal(posted[0].key, "card-existing-idem-key");
  assert.deepEqual(posted[0].request, request);
});

test("formatDuplicateWarningMessage formats just-now, 1 minute, and n minutes in EN and AM without raw keys", () => {
  const tEn = makeT("en");
  const tAm = makeT("am");

  assert.equal(computeDuplicateMinutesAgo(minutesBeforeNow(0, 45), NOW), 0);
  assert.equal(computeDuplicateMinutesAgo(minutesBeforeNow(1, 10), NOW), 1);
  assert.equal(computeDuplicateMinutesAgo(minutesBeforeNow(4, 59), NOW), 4);

  assert.equal(
    formatDuplicateWarningMessage("sale", 0, tEn),
    "You already saved this same sale just now. Save it again?",
  );
  assert.equal(
    formatDuplicateWarningMessage("sale", 1, tEn),
    "You already saved this same sale 1 minute ago. Save it again?",
  );
  assert.equal(
    formatDuplicateWarningMessage("sale", 4, tEn),
    "You already saved this same sale 4 minutes ago. Save it again?",
  );
  assert.equal(
    formatDuplicateWarningMessage("expense", 2, tEn),
    "You already saved this same expense 2 minutes ago. Save it again?",
  );

  for (const minutes of [0, 1, 5]) {
    for (const type of [
      "sale",
      "sale_return",
      "expense",
      "purchase",
      "inventory_adjustment",
      "customer_debt",
      "debt_payment",
    ]) {
      const amMsg = formatDuplicateWarningMessage(type, minutes, tAm);
      assert.equal(amMsg.includes("duplicateGuard."), false, amMsg);
      assert.equal(amMsg.includes("{"), false, amMsg);
      assert.ok(amMsg.trim().length > 0, amMsg);
    }
  }

  for (const key of [
    "duplicateGuard.warningBadge",
    "duplicateGuard.saveAgain",
    "duplicateGuard.dontSave",
    "duplicateGuard.skippedBadge",
    "duplicateGuard.skippedNote",
  ]) {
    const enVal = formatTranslation(key, undefined, "en");
    const amVal = formatTranslation(key, undefined, "am");
    assert.notEqual(enVal, key);
    assert.notEqual(amVal, key);
    assert.ok(amVal.trim().length > 0);
  }
});

test("assistant workspace wires duplicate check before createEvent and leaves PATCH updates and Undo unaffected", () => {
  const source = readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "../../components/assistant/assistant-workspace.tsx",
    ),
    "utf8",
  );

  const confirmStart = source.indexOf("async function confirmManualEvent");
  const confirmEnd = source.indexOf("function closeManual", confirmStart);
  assert.ok(confirmStart > 0 && confirmEnd > confirmStart);
  const confirmFn = source.slice(confirmStart, confirmEnd);

  const dupIdx = confirmFn.indexOf("await decideDuplicateBeforeSave(");
  const postIdx = confirmFn.indexOf("await confirmRecordedEvent(");
  assert.ok(dupIdx > 0 && postIdx > dupIdx);
  assert.match(confirmFn, /listEvents\(\s*\{\s*limit:\s*RECENT_EVENTS_DUPLICATE_LIMIT\s*\}/);

  // PATCH update and Undo handlers do not invoke duplicate checks
  const updateStart = source.indexOf("async function handleConfirmUpdate");
  const updateEnd = source.indexOf("function handleCancelUpdate", updateStart);
  assert.ok(updateStart > 0 && updateEnd > updateStart);
  assert.equal(
    source.slice(updateStart, updateEnd).includes("decideDuplicateBeforeSave"),
    false,
  );

  const undoStart = source.indexOf("async function handleUndoRecordedEvent");
  const undoEnd = source.indexOf("const hasInputText =", undoStart);
  assert.ok(undoStart > 0 && undoEnd > undoStart);
  assert.equal(
    source.slice(undoStart, undoEnd).includes("decideDuplicateBeforeSave"),
    false,
  );

  // Confirm modal renders Save again, Don't save, and Skipped state using i18n keys
  const modalStart = source.indexOf("{isManualModalOpen && (");
  const modalSrc = source.slice(modalStart);
  assert.match(modalSrc, /t\("duplicateGuard\.saveAgain"\)/);
  assert.match(modalSrc, /t\("duplicateGuard\.dontSave"\)/);
  assert.match(modalSrc, /t\("duplicateGuard\.skippedBadge"\)/);
  assert.match(modalSrc, /t\("duplicateGuard\.skippedNote"\)/);
  assert.match(modalSrc, /confirmManualEvent\(\{\s*skipDuplicateCheck:\s*true\s*\}\)/);
});

test("findRecentDuplicate and formatDuplicateWarningMessage support sale_return", () => {
  const tEn = makeT("en");
  const tAm = makeT("am");

  const savedReturn: EventRecord = {
    id: "evt_ret_1",
    event_type: "sale_return",
    data: {
      item: "Cotton Shirts",
      quantity: 2,
      amount: 450.5,
      currency: "ETB",
      customer: "Hana",
      date: TODAY,
    },
    created_at: minutesBeforeNow(2),
  };

  // Matches singular/plural item, decimal amount, default ETB currency, and same customer
  const match = findRecentDuplicate(
    {
      event_type: "sale_return",
      data: {
        item: "cotton shirt",
        quantity: 2,
        amount: 450.5,
        customer: "  hana ",
      },
    },
    [savedReturn],
    NOW,
  );
  assert.strictEqual(match, savedReturn);

  // Does not match a sale with identical fields
  assert.equal(
    findRecentDuplicate(
      {
        event_type: "sale",
        data: {
          item: "cotton shirt",
          quantity: 2,
          amount: 450.5,
          customer: "Hana",
        },
      },
      [savedReturn],
      NOW,
    ),
    null,
  );

  // Does not match different customer
  assert.equal(
    findRecentDuplicate(
      {
        event_type: "sale_return",
        data: {
          item: "cotton shirt",
          quantity: 2,
          amount: 450.5,
          customer: "Abebe",
        },
      },
      [savedReturn],
      NOW,
    ),
    null,
  );

  assert.equal(
    formatDuplicateWarningMessage("sale_return", 2, tEn),
    "You already saved this same return / refund 2 minutes ago. Save it again?",
  );
  const amMsg = formatDuplicateWarningMessage("sale_return", 2, tAm);
  assert.equal(amMsg.includes("duplicateGuard."), false);
  assert.match(amMsg, /ተመላሽ/);
});

test("formatBusinessDate uses Africa/Addis_Ababa (UTC+3) across midnight boundary and keeps duplicate detection aligned", () => {
  // 2026-12-17T20:59:59Z is 2026-12-17 23:59:59 in Addis
  assert.equal(formatBusinessDate(new Date("2026-12-17T20:59:59Z")), "2026-12-17");
  // 2026-12-17T21:00:00Z is 2026-12-18 00:00:00 in Addis
  assert.equal(formatBusinessDate(new Date("2026-12-17T21:00:00Z")), "2026-12-18");
  // 2026-12-17T22:30:00Z is 2026-12-18 01:30:00 in Addis (00:00–02:59 UTC+3 window)
  assert.equal(formatBusinessDate(new Date("2026-12-17T22:30:00Z")), "2026-12-18");
  // 2026-12-17T23:59:59Z is 2026-12-18 02:59:59 in Addis
  assert.equal(formatBusinessDate(new Date("2026-12-17T23:59:59Z")), "2026-12-18");

  // Backward-compatible formatLocalDate remains exported and returns YYYY-MM-DD
  assert.match(formatLocalDate(new Date("2026-12-17T22:30:00Z")), /^\d{4}-\d{2}-\d{2}$/);

  // Between 00:00 and 02:59 Addis time, a candidate omitting date matches a backend-saved
  // event stamped with the Addis business date ("2026-12-18") regardless of runtime TZ.
  const addisEarlyMorning = new Date("2026-12-17T22:30:00Z"); // 01:30 Addis on 2026-12-18
  const savedWithAddisDate: EventRecord = {
    id: "evt_midnight_1",
    event_type: "sale",
    data: {
      item: "coffee",
      quantity: 2,
      amount: 120,
      currency: "ETB",
      date: "2026-12-18",
    },
    created_at: "2026-12-17T22:27:00Z", // 3 minutes earlier
  };
  assert.strictEqual(
    findRecentDuplicate(
      {
        event_type: "sale",
        data: { item: "coffee", quantity: 2, amount: 120 },
      },
      [savedWithAddisDate],
      addisEarlyMorning,
    ),
    savedWithAddisDate,
  );

  // Also matches when saved event omits data.date and defaults from created_at in Addis
  const savedWithoutDate: EventRecord = {
    id: "evt_midnight_nodate",
    event_type: "sale",
    data: { item: "coffee", quantity: 2, amount: 120, currency: "ETB" },
    created_at: "2026-12-17T22:28:00Z",
  };
  assert.strictEqual(
    findRecentDuplicate(
      {
        event_type: "sale",
        data: { item: "coffee", quantity: 2, amount: 120 },
      },
      [savedWithoutDate],
      addisEarlyMorning,
    ),
    savedWithoutDate,
  );

  // Crossing Addis midnight: 23:58 Addis (2026-12-17) vs 00:02 Addis (2026-12-18) do NOT collide
  const justAfterMidnightAddis = new Date("2026-12-17T21:02:00Z"); // 00:02 Addis on 2026-12-18
  const justBeforeMidnightSaved: EventRecord = {
    id: "evt_before_midnight",
    event_type: "sale",
    data: { item: "coffee", quantity: 2, amount: 120, currency: "ETB" },
    created_at: "2026-12-17T20:58:00Z", // 23:58 Addis on 2026-12-17
  };
  assert.equal(
    findRecentDuplicate(
      {
        event_type: "sale",
        data: { item: "coffee", quantity: 2, amount: 120 },
      },
      [justBeforeMidnightSaved],
      justAfterMidnightAddis,
    ),
    null,
  );
});
