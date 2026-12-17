import { formatAmount } from "@/lib/format";

export type SalePurchaseEventType = "sale" | "purchase" | "sale_return";

export type ConfirmationTranslateFn = (
  key: string,
  values?: Record<string, string | number | undefined | null>,
) => string;

export type ParsedEventConfirmationData = Record<
  string,
  string | number | boolean | null | undefined
>;

const UNIT_PRICE_SCOPES = new Set([
  "each",
  "unit",
  "per_unit",
  "unit_price",
  "per_item",
]);

const TOTAL_PRICE_SCOPES = new Set([
  "total",
  "total_price",
  "total_amount",
]);

const PRICE_SCOPE_KEYS = [
  "amount_scope",
  "price_scope",
  "price_type",
  "pricing_mode",
] as const;

function trimmedString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function positiveFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

function normalizeParsedCurrency(value: unknown): string | null {
  const raw = trimmedString(value);
  if (!raw) return null;
  if (/^(?:birr|ብር)$/i.test(raw)) return "ETB";
  if (/^[A-Za-z]{3}$/.test(raw)) return raw.toUpperCase();
  return null;
}

function formatNumericWithSeparators(value: number): string {
  return value.toLocaleString("en-US", {
    minimumFractionDigits: value % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

function readExplicitPriceScope(
  data: ParsedEventConfirmationData,
): "each" | "total" | null {
  if (data.is_unit_price === true) {
    return "each";
  }

  for (const key of PRICE_SCOPE_KEYS) {
    const raw = trimmedString(data[key]);
    if (!raw) continue;
    const normalized = raw.toLowerCase().replace(/[\s-]+/g, "_");
    if (UNIT_PRICE_SCOPES.has(normalized)) {
      return "each";
    }
    if (TOTAL_PRICE_SCOPES.has(normalized)) {
      return "total";
    }
  }

  return null;
}

/**
 * Builds an explicit confirmation sentence for a parsed sale or purchase
 * strictly from parsed values, using the app's i18n dictionary.
 *
 * - Never invents a missing quantity, item, amount, currency, or date.
 * - Says "each" only when the engine result indicates a unit price.
 */
export function formatSalePurchaseConfirmation(
  eventType: SalePurchaseEventType,
  data: ParsedEventConfirmationData,
  t: ConfirmationTranslateFn,
): string {
  const item = trimmedString(data.item);
  const quantity = positiveFiniteNumber(data.quantity);
  const formattedQuantity =
    quantity !== null ? quantity.toLocaleString("en-US") : null;

  const subject =
    formattedQuantity !== null && item !== null
      ? `${formattedQuantity} ${item}`
      : item ?? formattedQuantity;

  const amount = positiveFiniteNumber(data.amount);
  const unitPrice = positiveFiniteNumber(data.unit_price);
  const explicitScope = readExplicitPriceScope(data);

  let numericPrice: number | null = null;
  let priceScope: "each" | "total" = "total";

  if (amount !== null) {
    numericPrice = amount;
    priceScope = explicitScope === "each" ? "each" : "total";
  } else if (unitPrice !== null) {
    numericPrice = unitPrice;
    priceScope = "each";
  }

  const parsedCurrency = normalizeParsedCurrency(data.currency);
  const formattedPrice =
    numericPrice !== null
      ? parsedCurrency !== null
        ? formatAmount(numericPrice, parsedCurrency)
        : formatNumericWithSeparators(numericPrice)
      : null;

  const prefix =
    eventType === "sale"
      ? "manualModal.confirmSale"
      : eventType === "sale_return"
        ? "manualModal.confirmSaleReturn"
        : "manualModal.confirmPurchase";

  if (subject !== null && formattedPrice !== null) {
    return t(
      priceScope === "each" ? `${prefix}Each` : `${prefix}Total`,
      { subject, amount: formattedPrice },
    );
  }

  if (subject !== null) {
    return t(`${prefix}SubjectOnly`, { subject });
  }

  if (formattedPrice !== null) {
    return t(
      priceScope === "each" ? `${prefix}AmountEach` : `${prefix}AmountTotal`,
      { amount: formattedPrice },
    );
  }

  return t(`${prefix}Fallback`);
}

/**
 * Returns an explicit parsed date string if present, or null when absent.
 */
export function extractExplicitDate(
  data: ParsedEventConfirmationData,
): string | null {
  return trimmedString(data.date);
}
