import type {
  EventFieldChange,
  EventRecord,
  EventType,
  InterpretationEventData,
  RecentEventContext,
} from "@/lib/api/types";
import {
  formatForeignCurrencySummary,
  type ParsedEventConfirmationData,
} from "@/lib/assistant/confirmation";
import { formatAmount } from "@/lib/format";
import type { InterpolationValues } from "@/lib/i18n/types";
import {
  extractDebtPaymentNote,
  formatDebtPaymentHeadline,
  formatSalePaymentSummary,
} from "@/lib/records/credit";
import { isEventType } from "@/lib/records/edit-form";

export type TranslateFn = (key: string, values?: InterpolationValues) => string;

function readString(data: Record<string, unknown>, key: string): string | undefined {
  const raw = data[key];
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readNumber(data: Record<string, unknown>, key: string): number | undefined {
  const raw = data[key];
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw === "string" && raw.trim()) {
    const parsed = Number(raw.trim());
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return undefined;
}

function roundUnitPrice(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * Builds the `context.recent_event` payload for `/interpret` from the most
 * recently saved (or corrected) event in the current chat session.
 * Computes `unit_price = amount / quantity` whenever both exist and quantity !== 0.
 */
export function buildRecentEventContext(
  event: EventRecord | null | undefined,
): RecentEventContext | null {
  if (!event || typeof event.id !== "string") {
    return null;
  }
  const id = event.id.trim();
  if (!id || !isEventType(event.event_type)) {
    return null;
  }

  const data = event.data ?? {};
  const context: RecentEventContext = {
    id,
    event_type: event.event_type,
  };

  const item = readString(data, "item");
  if (item !== undefined) context.item = item;

  const quantity = readNumber(data, "quantity");
  if (quantity !== undefined) context.quantity = quantity;

  const amount = readNumber(data, "amount");
  if (amount !== undefined) context.amount = amount;

  if (amount !== undefined && quantity !== undefined && quantity !== 0) {
    context.unit_price = roundUnitPrice(amount / quantity);
  }

  const currency = readString(data, "currency");
  if (currency !== undefined) context.currency = currency.toUpperCase();

  const originalAmount = readNumber(data, "original_amount");
  if (originalAmount !== undefined && originalAmount > 0) {
    context.original_amount = originalAmount;
  }

  const originalCurrency = readString(data, "original_currency");
  if (originalCurrency !== undefined) {
    context.original_currency = originalCurrency.toUpperCase();
  }

  const exchangeRate = readNumber(data, "exchange_rate");
  if (exchangeRate !== undefined && exchangeRate > 0) {
    context.exchange_rate = exchangeRate;
  }

  const customer = readString(data, "customer");
  if (customer !== undefined) context.customer = customer;

  const paidAmount = readNumber(data, "paid_amount");
  if (paidAmount !== undefined) context.paid_amount = paidAmount;

  const date = readString(data, "date");
  if (date !== undefined) context.date = date;

  return context;
}

/**
 * Clears `recentEvent` when the undone/deleted event matches its ID.
 */
export function clearRecentEventIfMatches(
  current: RecentEventContext | null,
  removedEventId: string | null | undefined,
): RecentEventContext | null {
  if (!current || !removedEventId) return current;
  return current.id === removedEventId.trim() ? null : current;
}

/**
 * Checks whether an `update_event` result targets the tracked recent event.
 */
export function doesUpdateMatchRecentEvent(
  updateEventId: string,
  recentEvent: RecentEventContext | null,
): boolean {
  if (!recentEvent) return false;
  return recentEvent.id === updateEventId.trim();
}

export type FormattedFieldChange = {
  field: string;
  label: string;
  fromText: string;
  toText: string;
  text: string;
};

const MONEY_FIELDS = new Set(["amount", "paid_amount"]);

function formatNumeric(value: number): string {
  return value.toLocaleString("en-US", {
    minimumFractionDigits: value % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

function fieldLabel(field: string, t: TranslateFn): string {
  const key = `correction.fields.${field}`;
  const translated = t(key);
  if (translated !== key) {
    return translated;
  }
  const readable = field.replace(/_/g, " ").trim();
  return readable ? readable.charAt(0).toUpperCase() + readable.slice(1) : field;
}

function resolveCurrency(data: InterpretationEventData | Record<string, unknown>): string {
  const raw = readString(data as Record<string, unknown>, "currency");
  if (!raw) return "ETB";
  if (/^(?:birr|ብር)$/i.test(raw)) return "ETB";
  return raw.toUpperCase();
}

function formatScalarValue(
  field: string,
  value: string | number | null,
  t: TranslateFn,
): string {
  if (value === null || value === "") {
    return t("correction.noneValue");
  }
  if (field === "direction" && typeof value === "string") {
    if (value === "owed_to_business") {
      return t("cards.debtDirectionOwedToBusiness");
    }
    if (value === "owed_by_business") {
      return t("cards.debtDirectionOwedByBusiness");
    }
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return formatNumeric(value);
  }
  return String(value);
}

/**
 * Formats each field diff in an `update_event.changes` map into human-readable items
 * such as "Quantity 3 -> 4" and "Amount 1,500 -> 2,000 ETB".
 */
export function formatUpdateChanges(
  changes: Record<string, EventFieldChange>,
  data: InterpretationEventData | Record<string, unknown>,
  t: TranslateFn,
): FormattedFieldChange[] {
  const currency = resolveCurrency(data);
  const items: FormattedFieldChange[] = [];

  for (const [field, change] of Object.entries(changes)) {
    if (!change) continue;
    const label = fieldLabel(field, t);
    const isMoney = MONEY_FIELDS.has(field);

    let fromText: string;
    let toText: string;

    if (isMoney) {
      const fromNum = typeof change.from === "number" && Number.isFinite(change.from)
        ? change.from
        : null;
      const toNum = typeof change.to === "number" && Number.isFinite(change.to)
        ? change.to
        : null;

      if (fromNum !== null && toNum !== null) {
        fromText = formatNumeric(fromNum);
        toText = formatAmount(toNum, currency);
      } else if (fromNum === null && toNum !== null) {
        fromText = t("correction.noneValue");
        toText = formatAmount(toNum, currency);
      } else if (fromNum !== null && toNum === null) {
        fromText = formatAmount(fromNum, currency);
        toText = t("correction.noneValue");
      } else {
        fromText = formatScalarValue(field, change.from, t);
        toText = formatScalarValue(field, change.to, t);
      }
    } else {
      fromText = formatScalarValue(field, change.from, t);
      toText = formatScalarValue(field, change.to, t);
    }

    items.push({
      field,
      label,
      fromText,
      toText,
      text: `${label} ${fromText} -> ${toText}`,
    });
  }

  return items;
}

/**
 * Formats an `update_event.changes` map into a single comma-separated summary:
 * e.g. "Quantity 3 -> 4, Amount 1,500 -> 2,000 ETB".
 */
export function formatUpdateChangesSummary(
  changes: Record<string, EventFieldChange>,
  data: InterpretationEventData | Record<string, unknown>,
  t: TranslateFn,
): string {
  return formatUpdateChanges(changes, data, t)
    .map((item) => item.text)
    .join(", ");
}

export type SavedCardDisplay = {
  headline: string;
  creditSummary?: string | null;
  conversionSummary?: string | null;
  noteText: string;
  recordedItem: string | null;
};

/**
 * Computes consistent saved-card display strings from an EventRecord so that
 * both initial saves and post-correction updates render identically.
 */
export function buildSavedCardDisplay(
  event: EventRecord,
  serverMessage: string,
  t: TranslateFn,
): SavedCardDisplay {
  const data = event.data ?? {};
  const eventType = event.event_type as EventType;
  const currency = resolveCurrency(data);
  const conversionSummary = formatForeignCurrencySummary(
    data as ParsedEventConfirmationData,
    t,
  );

  if (eventType === "sale") {
    const item = readString(data, "item") ?? "";
    const quantity = readNumber(data, "quantity") ?? 0;
    const amount = readNumber(data, "amount") ?? 0;
    const formatted = formatAmount(amount, currency);
    return {
      headline: t("cards.saleHeadline", { quantity, item, amount: formatted }),
      creditSummary: formatSalePaymentSummary(data, t),
      conversionSummary,
      noteText: serverMessage,
      recordedItem: item || null,
    };
  }

  if (eventType === "sale_return") {
    const item = readString(data, "item") ?? "";
    const quantity = readNumber(data, "quantity") ?? 0;
    const amount = readNumber(data, "amount") ?? 0;
    const formatted = formatAmount(amount, currency);
    return {
      headline: t("cards.saleReturnHeadline", { quantity, item, amount: formatted }),
      creditSummary: null,
      conversionSummary,
      noteText:
        serverMessage ||
        t("cards.saleReturnSummary", { quantity, item, amount: formatted }),
      recordedItem: item || null,
    };
  }

  if (eventType === "expense") {
    const description = readString(data, "description") ?? "";
    const amount = readNumber(data, "amount") ?? 0;
    const formatted = formatAmount(amount, currency);
    return {
      headline: t("cards.expenseHeadline", { description, amount: formatted }),
      creditSummary: null,
      conversionSummary,
      noteText: serverMessage,
      recordedItem: null,
    };
  }

  if (eventType === "debt_payment") {
    const headline = formatDebtPaymentHeadline(data, t);
    const note = extractDebtPaymentNote(data);
    return {
      headline,
      creditSummary: null,
      conversionSummary,
      noteText: note ? `${headline} · ${note}` : headline,
      recordedItem: null,
    };
  }

  if (eventType === "purchase") {
    const item = readString(data, "item") ?? "";
    const quantity = readNumber(data, "quantity") ?? 0;
    const amount = readNumber(data, "amount") ?? 0;
    const formatted = formatAmount(amount, currency);
    return {
      headline: t("cards.purchaseHeadline", { quantity, item, amount: formatted }),
      creditSummary: null,
      conversionSummary,
      noteText: serverMessage || t("cards.purchaseSummary", { quantity, item, amount: formatted }),
      recordedItem: item || null,
    };
  }

  if (eventType === "inventory_adjustment") {
    const item = readString(data, "item") ?? "";
    const quantity = readNumber(data, "quantity") ?? 0;
    return {
      headline: t("cards.inventoryHeadline", { quantity, item }),
      creditSummary: null,
      conversionSummary: null,
      noteText: serverMessage,
      recordedItem: item || null,
    };
  }

  const customer = readString(data, "customer") ?? "";
  const amount = readNumber(data, "amount") ?? 0;
  const formatted = formatAmount(amount, currency);
  return {
    headline: t("cards.debtHeadline", { customer, amount: formatted }),
    creditSummary: null,
    conversionSummary,
    noteText: serverMessage,
    recordedItem: null,
  };
}
