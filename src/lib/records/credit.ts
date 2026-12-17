import { formatAmount } from "@/lib/format";
import type { InterpolationValues } from "@/lib/i18n/types";

export type TranslateFn = (key: string, values?: InterpolationValues) => string;

export type SalePaymentBreakdown = {
  amount: number;
  paidAmount: number;
  owedAmount: number;
  currency: string;
  customer: string | null;
  isCredit: boolean;
  isFullCredit: boolean;
  isPartialCredit: boolean;
};

function readTrimmedString(
  data: Record<string, unknown>,
  key: string,
): string | null {
  const val = data[key];
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readFiniteNumber(
  data: Record<string, unknown>,
  key: string,
): number | null {
  const val = data[key];
  if (typeof val === "number" && Number.isFinite(val)) {
    return val;
  }
  if (typeof val === "string" && val.trim()) {
    const parsed = Number(val.trim());
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function readNormalizedCurrency(data: Record<string, unknown>): string {
  const raw = readTrimmedString(data, "currency");
  if (!raw) return "ETB";
  if (/^(?:birr|ብር)$/i.test(raw)) return "ETB";
  if (/^[A-Za-z]{3}$/.test(raw)) return raw.toUpperCase();
  return "ETB";
}

/**
 * Computes paid/owed breakdown for a sale event payload.
 * Absent or null `paid_amount` means fully paid (backward compatible).
 */
export function extractSalePaymentBreakdown(
  data: Record<string, unknown> | null | undefined,
): SalePaymentBreakdown | null {
  if (!data || typeof data !== "object") {
    return null;
  }

  const amount = readFiniteNumber(data, "amount");
  if (amount === null || amount <= 0) {
    return null;
  }

  const currency = readNormalizedCurrency(data);
  const customer = readTrimmedString(data, "customer");
  const rawPaid = data.paid_amount;

  if (rawPaid === undefined || rawPaid === null || rawPaid === "") {
    return {
      amount,
      paidAmount: amount,
      owedAmount: 0,
      currency,
      customer,
      isCredit: false,
      isFullCredit: false,
      isPartialCredit: false,
    };
  }

  const parsedPaid = readFiniteNumber(data, "paid_amount");
  if (parsedPaid === null || parsedPaid < 0) {
    return {
      amount,
      paidAmount: amount,
      owedAmount: 0,
      currency,
      customer,
      isCredit: false,
      isFullCredit: false,
      isPartialCredit: false,
    };
  }

  const paidAmount = Math.min(amount, parsedPaid);
  const owedAmount = Math.max(0, roundMoney(amount - paidAmount));
  const isCredit = owedAmount > 0;

  return {
    amount,
    paidAmount,
    owedAmount,
    currency,
    customer,
    isCredit,
    isFullCredit: isCredit && paidAmount === 0,
    isPartialCredit: isCredit && paidAmount > 0,
  };
}

/**
 * Formats a sale's credit/partial-payment detail for confirm and saved cards.
 * Returns null for fully paid sales.
 */
export function formatSalePaymentSummary(
  data: Record<string, unknown> | null | undefined,
  t: TranslateFn,
): string | null {
  const breakdown = extractSalePaymentBreakdown(data);
  if (!breakdown || !breakdown.isCredit) {
    return null;
  }

  const paid = formatAmount(breakdown.paidAmount, breakdown.currency);
  const owed = formatAmount(breakdown.owedAmount, breakdown.currency);

  if (breakdown.customer) {
    return t("cards.saleCreditWithCustomer", {
      customer: breakdown.customer,
      paid,
      owed,
    });
  }

  return t("cards.saleCreditSummary", { paid, owed });
}

/**
 * Compact paid/owed label for the records list (where customer is shown separately).
 * Returns null for fully paid sales.
 */
export function formatSalePaidOwedCompact(
  data: Record<string, unknown> | null | undefined,
  t: TranslateFn,
): string | null {
  const breakdown = extractSalePaymentBreakdown(data);
  if (!breakdown || !breakdown.isCredit) {
    return null;
  }

  const paid = formatAmount(breakdown.paidAmount, breakdown.currency);
  const owed = formatAmount(breakdown.owedAmount, breakdown.currency);
  return t("records.details.paidOwed", { paid, owed });
}

/**
 * Formats a debt_payment headline such as "Abebe paid back 400 ETB".
 */
export function formatDebtPaymentHeadline(
  data: Record<string, unknown> | null | undefined,
  t: TranslateFn,
): string {
  const customer = data ? readTrimmedString(data, "customer") : null;
  const amount = data ? readFiniteNumber(data, "amount") : null;
  const currency = data ? readNormalizedCurrency(data) : "ETB";

  if (customer && amount !== null && amount > 0) {
    return t("cards.debtPaymentHeadline", {
      customer,
      amount: formatAmount(amount, currency),
    });
  }

  if (customer) {
    return t("cards.debtPaymentCustomerOnly", { customer });
  }

  if (amount !== null && amount > 0) {
    return t("cards.debtPaymentAmountOnly", {
      amount: formatAmount(amount, currency),
    });
  }

  return t("cards.debtPaymentFallback");
}

/**
 * Extracts an optional trimmed note from a debt_payment payload.
 */
export function extractDebtPaymentNote(
  data: Record<string, unknown> | null | undefined,
): string | null {
  if (!data || typeof data !== "object") return null;
  return readTrimmedString(data, "note");
}
