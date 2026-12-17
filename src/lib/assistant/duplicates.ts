import { EVENT_TYPES, type EventRecord, type EventType } from "@/lib/api/types";
import {
  singularizeVariants,
  tokenizeItemText,
} from "@/lib/assistant/item-context";
import { normalizeStockItemName } from "@/lib/assistant/stock-guard";
import type { InterpolationValues } from "@/lib/i18n/types";
import { isValidIsoDate } from "@/lib/records/query";

export const DEFAULT_DUPLICATE_WINDOW_MINUTES = 10;
export const RECENT_EVENTS_DUPLICATE_LIMIT = 20;
export const DUPLICATE_CHECK_TIMEOUT_MS = 3_000;

type TranslateFn = (key: string, values?: InterpolationValues) => string;

export type DuplicateCandidate = {
  event_type: EventType | string;
  data: Record<string, unknown>;
};

export type EventListItemLike = {
  id?: string;
  event_type?: unknown;
  data?: unknown;
  created_at?: unknown;
  updated_at?: unknown;
  deleted_at?: unknown;
  is_deleted?: unknown;
  deleted?: unknown;
};

export type RecentEventsFetchResult<
  T extends EventListItemLike = EventRecord,
> =
  | {
      ok: true;
      data: {
        items: readonly T[];
      };
    }
  | {
      ok: false;
    };

export type DuplicateConfirmDecision<
  T extends EventListItemLike = EventRecord,
> =
  | {
      action: "save";
    }
  | {
      action: "warn";
      duplicate: T;
      minutesAgo: number;
    };

export type DecideDuplicateBeforeSaveArgs<
  T extends EventListItemLike = EventRecord,
> = {
  candidate: DuplicateCandidate;
  fetchRecentEvents: (options?: {
    timeoutMs?: number;
    signal?: AbortSignal;
  }) => Promise<RecentEventsFetchResult<T>>;
  bypassDuplicateCheck?: boolean;
  now?: Date;
  windowMinutes?: number;
  timeoutMs?: number;
};

const KNOWN_EVENT_TYPES = new Set<string>(EVENT_TYPES);
const ISO_DATE_PREFIX_RE = /^\d{4}-\d{2}-\d{2}/;
const STRICT_ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ADDIS_TIME_ZONE = "Africa/Addis_Ababa";
const ADDIS_UTC_OFFSET_MS = 3 * 60 * 60 * 1000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isOptionalStringOrNullish(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "string";
}

function normalizeText(value: unknown): string {
  if (typeof value !== "string") {
    return "";
  }
  return normalizeStockItemName(value);
}

function normalizeCurrency(value: unknown): string | null {
  if (value === undefined || value === null) {
    return "ETB";
  }
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return "ETB";
  }
  if (/^(?:birr|ብር)$/i.test(trimmed)) {
    return "ETB";
  }
  return trimmed.toUpperCase();
}

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

function numbersEqual(a: number | null, b: number | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return Math.abs(a - b) < 1e-6;
}

export function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Formats a Date as YYYY-MM-DD in the business timezone (Africa/Addis_Ababa, UTC+3)
 * with a deterministic UTC+3 offset fallback if Intl timezone formatting is unavailable.
 */
export function formatBusinessDate(date: Date): string {
  try {
    const formatted = new Intl.DateTimeFormat("en-CA", {
      timeZone: ADDIS_TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
    if (STRICT_ISO_DATE_RE.test(formatted)) {
      return formatted;
    }
  } catch {
    // Fall back to deterministic UTC+3 offset (Ethiopia does not observe DST).
  }
  const shifted = new Date(date.getTime() + ADDIS_UTC_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function extractNormalizedDate(value: unknown): string | null | "malformed" {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    return "malformed";
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (ISO_DATE_PREFIX_RE.test(trimmed)) {
    const isoPrefix = trimmed.slice(0, 10);
    return isValidIsoDate(isoPrefix) ? isoPrefix : "malformed";
  }
  return "malformed";
}

function parseTimestampMs(value: unknown): number | null {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

function isSoftDeleted(event: EventListItemLike): boolean {
  if (event.is_deleted === true || event.deleted === true) {
    return true;
  }
  if (event.deleted_at !== undefined && event.deleted_at !== null) {
    if (typeof event.deleted_at === "string") {
      return event.deleted_at.trim().length > 0;
    }
    if (event.deleted_at instanceof Date) {
      return Number.isFinite(event.deleted_at.getTime());
    }
    return Boolean(event.deleted_at);
  }
  return false;
}

function tokensMatchSingularPlural(tokenA: string, tokenB: string): boolean {
  if (tokenA === tokenB) return true;
  const variantsA = singularizeVariants(tokenA);
  const variantsB = singularizeVariants(tokenB);
  for (const va of variantsA) {
    for (const vb of variantsB) {
      if (va === vb) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Compares two item names case-, whitespace-, and singular/plural-insensitively,
 * reusing the existing item normalization and singularization helpers.
 */
export function areNormalizedItemsEqual(a: string, b: string): boolean {
  const normA = normalizeStockItemName(a);
  const normB = normalizeStockItemName(b);
  if (!normA || !normB) {
    return normA === normB;
  }
  if (normA === normB) {
    return true;
  }

  const tokensA = tokenizeItemText(normA);
  const tokensB = tokenizeItemText(normB);
  if (tokensA.length === 0 || tokensB.length === 0) {
    return false;
  }
  if (tokensA.length !== tokensB.length) {
    return false;
  }

  for (let i = 0; i < tokensA.length; i += 1) {
    if (!tokensMatchSingularPlural(tokensA[i], tokensB[i])) {
      return false;
    }
  }
  return true;
}

function isMatchingEventData(
  eventType: EventType,
  candidateData: Record<string, unknown>,
  eventData: Record<string, unknown>,
  candidateDate: string,
  eventDate: string,
): boolean {
  if (candidateDate !== eventDate) {
    return false;
  }

  const candCurrency = normalizeCurrency(candidateData.currency);
  const eventCurrency = normalizeCurrency(eventData.currency);
  if (candCurrency === null || eventCurrency === null) {
    return false;
  }
  if (candCurrency !== eventCurrency) {
    return false;
  }

  if (
    eventType === "sale" ||
    eventType === "purchase" ||
    eventType === "sale_return"
  ) {
    const candItem =
      typeof candidateData.item === "string" ? candidateData.item.trim() : "";
    const evItem =
      typeof eventData.item === "string" ? eventData.item.trim() : "";
    if (!candItem || !evItem || !areNormalizedItemsEqual(candItem, evItem)) {
      return false;
    }

    const candQty = parseFiniteNumber(candidateData.quantity);
    const evQty = parseFiniteNumber(eventData.quantity);
    if (candQty === null || evQty === null || !numbersEqual(candQty, evQty)) {
      return false;
    }

    const candAmt = parseFiniteNumber(candidateData.amount);
    const evAmt = parseFiniteNumber(eventData.amount);
    if (candAmt === null || evAmt === null || !numbersEqual(candAmt, evAmt)) {
      return false;
    }

    if (
      !isOptionalStringOrNullish(candidateData.customer) ||
      !isOptionalStringOrNullish(eventData.customer)
    ) {
      return false;
    }
    return (
      normalizeText(candidateData.customer) ===
      normalizeText(eventData.customer)
    );
  }

  if (eventType === "expense") {
    if (
      !isOptionalStringOrNullish(candidateData.description) ||
      !isOptionalStringOrNullish(eventData.description) ||
      !isOptionalStringOrNullish(candidateData.category) ||
      !isOptionalStringOrNullish(eventData.category)
    ) {
      return false;
    }

    const candDesc = normalizeText(candidateData.description);
    const evDesc = normalizeText(eventData.description);
    const candCat = normalizeText(candidateData.category);
    const evCat = normalizeText(eventData.category);

    if ((!candDesc && !candCat) || (!evDesc && !evCat)) {
      return false;
    }
    if (candDesc !== evDesc || candCat !== evCat) {
      return false;
    }

    const candAmt = parseFiniteNumber(candidateData.amount);
    const evAmt = parseFiniteNumber(eventData.amount);
    if (candAmt === null || evAmt === null || !numbersEqual(candAmt, evAmt)) {
      return false;
    }

    return true;
  }

  if (eventType === "inventory_adjustment") {
    const candItem =
      typeof candidateData.item === "string" ? candidateData.item.trim() : "";
    const evItem =
      typeof eventData.item === "string" ? eventData.item.trim() : "";
    if (!candItem || !evItem || !areNormalizedItemsEqual(candItem, evItem)) {
      return false;
    }

    const candQty = parseFiniteNumber(candidateData.quantity);
    const evQty = parseFiniteNumber(eventData.quantity);
    if (candQty === null || evQty === null || !numbersEqual(candQty, evQty)) {
      return false;
    }

    const candAmt = parseFiniteNumber(candidateData.amount);
    const evAmt = parseFiniteNumber(eventData.amount);
    return numbersEqual(candAmt, evAmt);
  }

  if (eventType === "customer_debt") {
    if (
      typeof candidateData.customer !== "string" ||
      typeof eventData.customer !== "string" ||
      typeof candidateData.direction !== "string" ||
      typeof eventData.direction !== "string"
    ) {
      return false;
    }

    const candCust = normalizeText(candidateData.customer);
    const evCust = normalizeText(eventData.customer);
    if (!candCust || !evCust || candCust !== evCust) {
      return false;
    }

    const candDir = normalizeText(candidateData.direction);
    const evDir = normalizeText(eventData.direction);
    if (!candDir || !evDir || candDir !== evDir) {
      return false;
    }

    const candAmt = parseFiniteNumber(candidateData.amount);
    const evAmt = parseFiniteNumber(eventData.amount);
    return candAmt !== null && evAmt !== null && numbersEqual(candAmt, evAmt);
  }

  // debt_payment
  if (
    typeof candidateData.customer !== "string" ||
    typeof eventData.customer !== "string"
  ) {
    return false;
  }

  const candCust = normalizeText(candidateData.customer);
  const evCust = normalizeText(eventData.customer);
  if (!candCust || !evCust || candCust !== evCust) {
    return false;
  }

  const candAmt = parseFiniteNumber(candidateData.amount);
  const evAmt = parseFiniteNumber(eventData.amount);
  return candAmt !== null && evAmt !== null && numbersEqual(candAmt, evAmt);
}

/**
 * Finds the most recent active saved event matching `candidate` within
 * `windowMinutes` before `now`. Ignores soft-deleted and malformed rows.
 */
export function findRecentDuplicate<T extends EventListItemLike>(
  candidate: DuplicateCandidate,
  events: readonly (T | null | undefined)[] | null | undefined,
  now: Date = new Date(),
  windowMinutes: number = DEFAULT_DUPLICATE_WINDOW_MINUTES,
): T | null {
  if (!candidate || typeof candidate !== "object") {
    return null;
  }
  if (typeof candidate.event_type !== "string") {
    return null;
  }
  const candidateType = candidate.event_type.trim().toLowerCase();
  if (!KNOWN_EVENT_TYPES.has(candidateType)) {
    return null;
  }
  if (!isPlainObject(candidate.data)) {
    return null;
  }
  if (!Array.isArray(events) || events.length === 0) {
    return null;
  }
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    return null;
  }
  if (
    typeof windowMinutes !== "number" ||
    !Number.isFinite(windowMinutes) ||
    windowMinutes <= 0
  ) {
    return null;
  }

  const candidateDateRaw = extractNormalizedDate(candidate.data.date);
  if (candidateDateRaw === "malformed") {
    return null;
  }
  const candidateDate = candidateDateRaw ?? formatBusinessDate(now);
  const nowMs = now.getTime();
  const windowMs = windowMinutes * 60_000;

  let bestMatch: T | null = null;
  let bestCreatedMs = -Infinity;

  for (const rawEvent of events) {
    if (!isPlainObject(rawEvent)) {
      continue;
    }
    const event = rawEvent as T;
    if (isSoftDeleted(event)) {
      continue;
    }
    if (typeof event.event_type !== "string") {
      continue;
    }
    if (event.event_type.trim().toLowerCase() !== candidateType) {
      continue;
    }
    if (!isPlainObject(event.data)) {
      continue;
    }

    const createdMs = parseTimestampMs(event.created_at);
    if (createdMs === null) {
      continue;
    }
    const elapsedMs = nowMs - createdMs;
    if (elapsedMs < 0 || elapsedMs > windowMs) {
      continue;
    }

    const eventDateRaw = extractNormalizedDate(event.data.date);
    if (eventDateRaw === "malformed") {
      continue;
    }
    const eventDate = eventDateRaw ?? formatBusinessDate(new Date(createdMs));

    if (
      !isMatchingEventData(
        candidateType as EventType,
        candidate.data,
        event.data,
        candidateDate,
        eventDate,
      )
    ) {
      continue;
    }

    if (bestMatch === null || createdMs > bestCreatedMs) {
      bestMatch = event;
      bestCreatedMs = createdMs;
    }
  }

  return bestMatch;
}

/**
 * Returns whole elapsed minutes between `createdAt` and `now` (0 when under 1 minute).
 */
export function computeDuplicateMinutesAgo(
  createdAt: unknown,
  now: Date = new Date(),
): number {
  const createdMs = parseTimestampMs(createdAt);
  const nowMs = now.getTime();
  if (createdMs === null || !Number.isFinite(nowMs)) {
    return 0;
  }
  const elapsedMs = Math.max(0, nowMs - createdMs);
  return Math.floor(elapsedMs / 60_000);
}

/**
 * Formats the localized duplicate warning prompt:
 * e.g. "You already saved this same sale 3 minutes ago. Save it again?"
 * or   "You already saved this same sale just now. Save it again?"
 */
export function formatDuplicateWarningMessage(
  eventType: EventType | string,
  minutesAgo: number,
  t: TranslateFn,
): string {
  const normalizedType =
    typeof eventType === "string" ? eventType.trim().toLowerCase() : "";
  const eventLabelKey = `duplicateGuard.eventTypes.${normalizedType}`;
  const translatedLabel = normalizedType ? t(eventLabelKey) : eventLabelKey;
  const eventLabel =
    translatedLabel !== eventLabelKey
      ? translatedLabel
      : t("duplicateGuard.eventTypes.default");

  if (!Number.isFinite(minutesAgo) || minutesAgo < 1) {
    return t("duplicateGuard.messageJustNow", { eventType: eventLabel });
  }
  const roundedMinutes = Math.floor(minutesAgo);
  if (roundedMinutes === 1) {
    return t("duplicateGuard.messageOneMinute", { eventType: eventLabel });
  }
  return t("duplicateGuard.messageMinutes", {
    eventType: eventLabel,
    minutes: roundedMinutes,
  });
}

/**
 * Pure confirm-flow decision helper invoked before POST /api/v1/events.
 *
 * - When `bypassDuplicateCheck` is true ("Save again"), skips fetching and saves immediately.
 * - Fetches recent events with a bounded timeout (default 3s). On any error or timeout,
 *   never blocks saving and returns `{ action: "save" }`.
 * - If a recent duplicate is found, returns `{ action: "warn", duplicate, minutesAgo }`.
 */
export async function decideDuplicateBeforeSave<
  T extends EventListItemLike = EventRecord,
>(
  args: DecideDuplicateBeforeSaveArgs<T>,
): Promise<DuplicateConfirmDecision<T>> {
  if (args.bypassDuplicateCheck) {
    return { action: "save" };
  }

  const timeoutMs =
    typeof args.timeoutMs === "number" &&
    Number.isFinite(args.timeoutMs) &&
    args.timeoutMs > 0
      ? args.timeoutMs
      : DUPLICATE_CHECK_TIMEOUT_MS;

  const controller = new AbortController();
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  try {
    const fetchPromise = Promise.resolve()
      .then(() =>
        args.fetchRecentEvents({
          timeoutMs,
          signal: controller.signal,
        }),
      )
      .catch(() => null);

    const timeoutPromise = new Promise<null>((resolve) => {
      timeoutId = setTimeout(() => {
        controller.abort();
        resolve(null);
      }, timeoutMs);
    });

    const response = await Promise.race([fetchPromise, timeoutPromise]);
    if (!response || !response.ok || !Array.isArray(response.data?.items)) {
      return { action: "save" };
    }

    const now = args.now ?? new Date();
    const duplicate = findRecentDuplicate(
      args.candidate,
      response.data.items,
      now,
      args.windowMinutes ?? DEFAULT_DUPLICATE_WINDOW_MINUTES,
    );

    if (!duplicate) {
      return { action: "save" };
    }

    return {
      action: "warn",
      duplicate,
      minutesAgo: computeDuplicateMinutesAgo(duplicate.created_at, now),
    };
  } catch {
    return { action: "save" };
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
  }
}
