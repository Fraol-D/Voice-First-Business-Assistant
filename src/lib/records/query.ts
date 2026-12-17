import { EVENT_TYPES, type EventType, type ListEventsFilters } from "@/lib/api/types";

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

export type RecordsTypeFilter = "all" | EventType;

export type DateRangeValidationError =
  | "invalidStart"
  | "invalidEnd"
  | "startAfterEnd";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validates a YYYY-MM-DD calendar date strictly (e.g. rejects 2026-02-30).
 */
export function isValidIsoDate(value: string): boolean {
  const trimmed = value.trim();
  if (!ISO_DATE_RE.test(trimmed)) {
    return false;
  }
  const [yearStr, monthStr, dayStr] = trimmed.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/**
 * Validates optional start/end inclusive business date filters.
 */
export function validateDateRange(
  start?: string | null,
  end?: string | null,
): DateRangeValidationError | null {
  const cleanStart = typeof start === "string" ? start.trim() : "";
  const cleanEnd = typeof end === "string" ? end.trim() : "";

  if (cleanStart && !isValidIsoDate(cleanStart)) {
    return "invalidStart";
  }
  if (cleanEnd && !isValidIsoDate(cleanEnd)) {
    return "invalidEnd";
  }
  if (cleanStart && cleanEnd && cleanStart > cleanEnd) {
    return "startAfterEnd";
  }
  return null;
}

/**
 * Builds normalized ListEventsFilters from UI filter state.
 */
export function buildFiltersFromUiState(args: {
  typeFilter: RecordsTypeFilter;
  start?: string;
  end?: string;
  limit?: number;
  offset?: number;
}): ListEventsFilters {
  const filters: ListEventsFilters = {
    limit: args.limit ?? DEFAULT_PAGE_SIZE,
    offset: Math.max(0, Math.floor(args.offset ?? 0)),
  };

  if (args.typeFilter !== "all") {
    filters.types = [args.typeFilter];
  }

  const start = args.start?.trim();
  if (start) {
    filters.start = start;
  }

  const end = args.end?.trim();
  if (end) {
    filters.end = end;
  }

  return filters;
}

/**
 * Converts typed ListEventsFilters into URLSearchParams for GET /api/v1/events.
 */
export function buildEventsQueryParams(
  filters?: ListEventsFilters | null,
): URLSearchParams {
  const params = new URLSearchParams();
  if (!filters) {
    return params;
  }

  if (Array.isArray(filters.types) && filters.types.length > 0) {
    const validSet = new Set<string>(EVENT_TYPES);
    const seen = new Set<string>();
    const normalizedTypes: string[] = [];
    for (const rawType of filters.types) {
      if (typeof rawType !== "string") continue;
      const trimmed = rawType.trim();
      if (!validSet.has(trimmed) || seen.has(trimmed)) continue;
      seen.add(trimmed);
      normalizedTypes.push(trimmed);
    }
    if (normalizedTypes.length > 0) {
      params.set("types", normalizedTypes.join(","));
    }
  }

  const start = typeof filters.start === "string" ? filters.start.trim() : "";
  if (start) {
    params.set("start", start);
  }

  const end = typeof filters.end === "string" ? filters.end.trim() : "";
  if (end) {
    params.set("end", end);
  }

  if (typeof filters.limit === "number" && Number.isFinite(filters.limit)) {
    const clampedLimit = Math.max(
      1,
      Math.min(MAX_PAGE_SIZE, Math.floor(filters.limit)),
    );
    params.set("limit", String(clampedLimit));
  }

  if (typeof filters.offset === "number" && Number.isFinite(filters.offset)) {
    const clampedOffset = Math.max(0, Math.floor(filters.offset));
    params.set("offset", String(clampedOffset));
  }

  return params;
}

/**
 * Formats query string (with leading "?") or "" when empty.
 */
export function buildEventsQueryString(
  filters?: ListEventsFilters | null,
): string {
  const qs = buildEventsQueryParams(filters).toString();
  return qs ? `?${qs}` : "";
}

export type PaginationSummary = {
  start: number;
  end: number;
  total: number;
  limit: number;
  offset: number;
  page: number;
  totalPages: number;
  hasPrev: boolean;
  hasNext: boolean;
  prevOffset: number;
  nextOffset: number;
};

/**
 * Computes "x–y of total" pagination metadata and Previous/Next offsets.
 */
export function computePagination(args: {
  total: number;
  limit?: number;
  offset?: number;
  itemCount?: number;
}): PaginationSummary {
  const total =
    Number.isFinite(args.total) && args.total > 0 ? Math.floor(args.total) : 0;
  const limit =
    typeof args.limit === "number" &&
    Number.isFinite(args.limit) &&
    args.limit > 0
      ? Math.max(1, Math.min(MAX_PAGE_SIZE, Math.floor(args.limit)))
      : DEFAULT_PAGE_SIZE;
  const offset =
    typeof args.offset === "number" &&
    Number.isFinite(args.offset) &&
    args.offset > 0
      ? Math.floor(args.offset)
      : 0;

  const visibleCount =
    typeof args.itemCount === "number" && Number.isFinite(args.itemCount)
      ? Math.max(0, Math.floor(args.itemCount))
      : Math.max(0, Math.min(limit, total - offset));

  const start = total === 0 || visibleCount === 0 ? 0 : offset + 1;
  const end =
    total === 0 || visibleCount === 0
      ? 0
      : Math.min(total, offset + visibleCount);

  const hasPrev = offset > 0;
  const hasNext = offset + limit < total;
  const prevOffset = Math.max(0, offset - limit);
  const nextOffset = hasNext ? offset + limit : offset;
  const totalPages = total === 0 ? 1 : Math.ceil(total / limit);
  const page = Math.min(totalPages, Math.floor(offset / limit) + 1);

  return {
    start,
    end,
    total,
    limit,
    offset,
    page,
    totalPages,
    hasPrev,
    hasNext,
    prevOffset,
    nextOffset,
  };
}

/**
 * Steps back one page when deleting the last visible item on a non-first page.
 */
export function clampOffsetAfterDelete(args: {
  totalAfterDelete: number;
  limit: number;
  currentOffset: number;
}): number {
  const total = Math.max(0, Math.floor(args.totalAfterDelete));
  const limit = Math.max(1, Math.floor(args.limit || DEFAULT_PAGE_SIZE));
  const currentOffset = Math.max(0, Math.floor(args.currentOffset));

  if (total === 0) {
    return 0;
  }
  if (currentOffset < total) {
    return currentOffset;
  }
  return Math.floor((total - 1) / limit) * limit;
}
