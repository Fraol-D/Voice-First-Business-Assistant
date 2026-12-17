import assert from "node:assert/strict";
import test from "node:test";
import { formatTranslation } from "@/lib/i18n";
import {
  buildEventsQueryParams,
  buildEventsQueryString,
  buildFiltersFromUiState,
  clampOffsetAfterDelete,
  computePagination,
  DEFAULT_PAGE_SIZE,
  isValidIsoDate,
  MAX_PAGE_SIZE,
  validateDateRange,
} from "./query";

test("buildEventsQueryString serializes types, dates, limit, and offset and omits empty filters", () => {
  assert.equal(buildEventsQueryString(undefined), "");
  assert.equal(buildEventsQueryString({}), "");

  const params = buildEventsQueryParams({
    types: ["sale", "purchase", "sale"],
    start: " 2026-10-01 ",
    end: "2026-10-31",
    limit: 20,
    offset: 40,
  });
  assert.equal(params.get("types"), "sale,purchase");
  assert.equal(params.get("start"), "2026-10-01");
  assert.equal(params.get("end"), "2026-10-31");
  assert.equal(params.get("limit"), "20");
  assert.equal(params.get("offset"), "40");

  // Clamps limit into [1, MAX_PAGE_SIZE] and offset >= 0
  const clamped = buildEventsQueryParams({
    limit: 999,
    offset: -15,
  });
  assert.equal(clamped.get("limit"), String(MAX_PAGE_SIZE));
  assert.equal(clamped.get("offset"), "0");
});

test("buildFiltersFromUiState omits types when filter is all and includes single type otherwise", () => {
  const allFilter = buildFiltersFromUiState({
    typeFilter: "all",
    start: "",
    end: "",
    offset: 0,
  });
  assert.equal("types" in allFilter, false);
  assert.equal("start" in allFilter, false);
  assert.equal("end" in allFilter, false);
  assert.equal(allFilter.limit, DEFAULT_PAGE_SIZE);
  assert.equal(allFilter.offset, 0);

  const saleFilter = buildFiltersFromUiState({
    typeFilter: "customer_debt",
    start: "2026-10-01",
    end: "2026-10-15",
    limit: 20,
    offset: 20,
  });
  assert.deepEqual(saleFilter, {
    types: ["customer_debt"],
    start: "2026-10-01",
    end: "2026-10-15",
    limit: 20,
    offset: 20,
  });
});

test("isValidIsoDate and validateDateRange enforce real calendar dates and ordering", () => {
  assert.equal(isValidIsoDate("2026-10-08"), true);
  assert.equal(isValidIsoDate("2024-02-29"), true);
  assert.equal(isValidIsoDate("2026-02-29"), false);
  assert.equal(isValidIsoDate("2026-02-30"), false);
  assert.equal(isValidIsoDate("2026-13-01"), false);
  assert.equal(isValidIsoDate("10/08/2026"), false);

  assert.equal(validateDateRange("", ""), null);
  assert.equal(validateDateRange("2026-10-01", "2026-10-01"), null);
  assert.equal(validateDateRange("2026-10-01", "2026-10-15"), null);
  assert.equal(validateDateRange("2026-10-20", "2026-10-15"), "startAfterEnd");
  assert.equal(validateDateRange("bad-date", "2026-10-15"), "invalidStart");
  assert.equal(validateDateRange("2026-10-01", "2026-02-30"), "invalidEnd");
});

test("computePagination calculates ranges, page numbers, and Previous/Next bounds", () => {
  const empty = computePagination({ total: 0, limit: 20, offset: 0, itemCount: 0 });
  assert.deepEqual(empty, {
    start: 0,
    end: 0,
    total: 0,
    limit: 20,
    offset: 0,
    page: 1,
    totalPages: 1,
    hasPrev: false,
    hasNext: false,
    prevOffset: 0,
    nextOffset: 0,
  });

  const firstPage = computePagination({ total: 45, limit: 20, offset: 0, itemCount: 20 });
  assert.equal(firstPage.start, 1);
  assert.equal(firstPage.end, 20);
  assert.equal(firstPage.hasPrev, false);
  assert.equal(firstPage.hasNext, true);
  assert.equal(firstPage.nextOffset, 20);
  assert.equal(firstPage.page, 1);
  assert.equal(firstPage.totalPages, 3);

  const middlePage = computePagination({ total: 45, limit: 20, offset: 20, itemCount: 20 });
  assert.equal(middlePage.start, 21);
  assert.equal(middlePage.end, 40);
  assert.equal(middlePage.hasPrev, true);
  assert.equal(middlePage.hasNext, true);
  assert.equal(middlePage.prevOffset, 0);
  assert.equal(middlePage.nextOffset, 40);

  const lastPage = computePagination({ total: 45, limit: 20, offset: 40, itemCount: 5 });
  assert.equal(lastPage.start, 41);
  assert.equal(lastPage.end, 45);
  assert.equal(lastPage.hasPrev, true);
  assert.equal(lastPage.hasNext, false);
  assert.equal(lastPage.prevOffset, 20);
  assert.equal(lastPage.nextOffset, 40);
});

test("clampOffsetAfterDelete steps back a page when deleting the last item on a non-first page", () => {
  assert.equal(
    clampOffsetAfterDelete({ totalAfterDelete: 20, limit: 20, currentOffset: 20 }),
    0,
  );
  assert.equal(
    clampOffsetAfterDelete({ totalAfterDelete: 21, limit: 20, currentOffset: 20 }),
    20,
  );
  assert.equal(
    clampOffsetAfterDelete({ totalAfterDelete: 0, limit: 20, currentOffset: 20 }),
    0,
  );
  assert.equal(
    clampOffsetAfterDelete({ totalAfterDelete: 40, limit: 20, currentOffset: 40 }),
    20,
  );
});

test("debt_payment records filter serializes cleanly and has EN/AM filter and badge labels", () => {
  const filters = buildFiltersFromUiState({
    typeFilter: "debt_payment",
    start: "2026-10-01",
    end: "2026-10-31",
    limit: 20,
    offset: 0,
  });
  assert.deepEqual(filters, {
    types: ["debt_payment"],
    start: "2026-10-01",
    end: "2026-10-31",
    limit: 20,
    offset: 0,
  });
  assert.equal(
    buildEventsQueryString({ types: ["customer_debt", "debt_payment"] }),
    "?types=customer_debt%2Cdebt_payment",
  );

  for (const key of [
    "records.filters.debt_payment",
    "records.badges.debt_payment",
    "manualModal.types.debt_payment",
  ]) {
    const en = formatTranslation(key, undefined, "en");
    const am = formatTranslation(key, undefined, "am");
    assert.notEqual(en, key);
    assert.notEqual(am, key);
    assert.ok(en.trim().length > 0);
    assert.ok(am.trim().length > 0);
  }
});

test("sale_return records filter serializes cleanly and has EN/AM filter, badge, and card labels", () => {
  const filters = buildFiltersFromUiState({
    typeFilter: "sale_return",
    start: "2026-12-01",
    end: "2026-12-31",
    limit: 20,
    offset: 0,
  });
  assert.deepEqual(filters, {
    types: ["sale_return"],
    start: "2026-12-01",
    end: "2026-12-31",
    limit: 20,
    offset: 0,
  });
  assert.equal(
    buildEventsQueryString({ types: ["sale", "sale_return"] }),
    "?types=sale%2Csale_return",
  );

  for (const key of [
    "records.filters.sale_return",
    "records.badges.sale_return",
    "manualModal.types.sale_return",
    "cards.saleReturnRecorded",
  ]) {
    assert.equal(formatTranslation(key, undefined, "en"), "Return / Refund");
    assert.equal(formatTranslation(key, undefined, "am"), "ተመላሽ");
  }
});
