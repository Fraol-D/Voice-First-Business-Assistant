import { EVENT_TYPES, type EventRecord, type EventType } from "@/lib/api/types";
import { formatBusinessDate } from "@/lib/assistant/duplicates";
import { isValidIsoDate } from "@/lib/records/query";

export const DEBT_DIRECTIONS = [
  "owed_to_business",
  "owed_by_business",
] as const;

export type DebtDirection = (typeof DEBT_DIRECTIONS)[number];

export type RecordEditFormValues = {
  item: string;
  quantity: string;
  amount: string;
  paid_amount: string;
  currency: string;
  customer: string;
  supplier: string;
  description: string;
  category: string;
  reason: string;
  direction: string;
  note: string;
  date: string;
};

export type EditFormValidationError = {
  field: string;
  messageKey: string;
  fallbackMessage: string;
};

export type EditFormBuildResult =
  | {
      ok: true;
      data: Record<string, unknown>;
    }
  | {
      ok: false;
      error: EditFormValidationError;
    };

const CURRENCY_RE = /^[A-Za-z]{3}$/;

export function isEventType(value: string): value is EventType {
  return (EVENT_TYPES as readonly string[]).includes(value);
}

function readString(data: Record<string, unknown>, key: string): string {
  const val = data[key];
  if (typeof val === "string") {
    return val.trim();
  }
  return "";
}

function readNumberString(data: Record<string, unknown>, key: string): string {
  const val = data[key];
  if (typeof val === "number" && Number.isFinite(val)) {
    return String(val);
  }
  if (typeof val === "string") {
    return val.trim();
  }
  return "";
}

function readCurrency(data: Record<string, unknown>): string {
  const raw = readString(data, "currency");
  if (!raw || /^(?:birr|ብር)$/i.test(raw)) {
    return "ETB";
  }
  return raw.toUpperCase();
}

/**
 * Pre-fills edit form string fields from a stored EventRecord's data payload.
 */
export function createEditFormValues(
  eventType: EventType,
  data: Record<string, unknown>,
): RecordEditFormValues {
  const rawDirection = readString(data, "direction");
  const direction = (DEBT_DIRECTIONS as readonly string[]).includes(
    rawDirection,
  )
    ? rawDirection
    : "owed_to_business";

  return {
    item: readString(data, "item"),
    quantity: readNumberString(data, "quantity"),
    amount: readNumberString(data, "amount"),
    paid_amount:
      eventType === "sale" ? readNumberString(data, "paid_amount") : "",
    currency: eventType === "inventory_adjustment" ? "" : readCurrency(data),
    customer: readString(data, "customer"),
    supplier: readString(data, "supplier"),
    description: readString(data, "description"),
    category: readString(data, "category"),
    reason: readString(data, "reason"),
    direction,
    note: readString(data, "note"),
    date: readString(data, "date"),
  };
}

function parseFiniteNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return null;
  }
  return parsed;
}

function validateCurrency(
  raw: string,
): { ok: true; value: string } | { ok: false; error: EditFormValidationError } {
  const trimmed = raw.trim();
  if (!CURRENCY_RE.test(trimmed)) {
    return {
      ok: false,
      error: {
        field: "currency",
        messageKey: "records.validation.invalidCurrency",
        fallbackMessage: "Currency must be a 3-letter code (e.g. ETB, USD).",
      },
    };
  }
  return { ok: true, value: trimmed.toUpperCase() };
}

function applyOptionalDate(
  nextData: Record<string, unknown>,
  rawDate: string,
): EditFormValidationError | null {
  const trimmed = rawDate.trim();
  if (!trimmed) {
    delete nextData.date;
    return null;
  }
  if (!isValidIsoDate(trimmed)) {
    return {
      field: "date",
      messageKey: "records.validation.invalidDate",
      fallbackMessage: "Date must be a valid YYYY-MM-DD date.",
    };
  }
  nextData.date = trimmed;
  return null;
}

/**
 * Validates edit form values consistently with create rules and produces the
 * full replacement `data` object while preserving unknown keys (e.g. `unit`).
 */
export function validateAndBuildEventData(
  eventType: EventType,
  values: RecordEditFormValues,
  originalData: Record<string, unknown>,
): EditFormBuildResult {
  const nextData: Record<string, unknown> = { ...originalData };

  const dateError = applyOptionalDate(nextData, values.date);
  if (dateError) {
    return { ok: false, error: dateError };
  }

  if (
    eventType === "sale" ||
    eventType === "purchase" ||
    eventType === "sale_return"
  ) {
    const item = values.item.trim();
    if (!item) {
      return {
        ok: false,
        error: {
          field: "item",
          messageKey: "validation.enterItem",
          fallbackMessage: "Enter the item name.",
        },
      };
    }

    const quantity = parseFiniteNumber(values.quantity);
    if (quantity === null || quantity <= 0) {
      return {
        ok: false,
        error: {
          field: "quantity",
          messageKey: "validation.enterQuantity",
          fallbackMessage: "Quantity must be greater than zero.",
        },
      };
    }

    const amount = parseFiniteNumber(values.amount);
    if (amount === null || amount <= 0) {
      return {
        ok: false,
        error: {
          field: "amount",
          messageKey: "validation.enterAmount",
          fallbackMessage: "Amount must be greater than zero.",
        },
      };
    }

    const currencyResult = validateCurrency(values.currency);
    if (!currencyResult.ok) {
      return currencyResult;
    }

    nextData.item = item;
    nextData.quantity = quantity;
    nextData.amount = amount;
    nextData.currency = currencyResult.value;

    if (eventType === "sale") {
      const customer = values.customer.trim();
      const rawPaid = values.paid_amount.trim();

      if (rawPaid !== "") {
        const paid = parseFiniteNumber(rawPaid);
        if (paid === null || paid < 0) {
          return {
            ok: false,
            error: {
              field: "paid_amount",
              messageKey: "records.validation.invalidPaidAmount",
              fallbackMessage: "Paid amount must be zero or greater.",
            },
          };
        }
        if (paid > amount) {
          return {
            ok: false,
            error: {
              field: "paid_amount",
              messageKey: "records.validation.paidExceedsAmount",
              fallbackMessage: "Paid amount cannot exceed the total sale amount.",
            },
          };
        }
        if (paid < amount && !customer) {
          return {
            ok: false,
            error: {
              field: "customer",
              messageKey: "records.validation.customerRequiredForCredit",
              fallbackMessage:
                "Customer name is required when an amount is still owed.",
            },
          };
        }
        nextData.paid_amount = paid;
      } else {
        delete nextData.paid_amount;
      }

      if (customer) {
        nextData.customer = customer;
      } else {
        delete nextData.customer;
      }
    } else if (eventType === "sale_return") {
      const customer = values.customer.trim();
      if (customer) {
        nextData.customer = customer;
      } else {
        delete nextData.customer;
      }
    } else {
      const supplier = values.supplier.trim();
      if (supplier) {
        nextData.supplier = supplier;
      } else {
        delete nextData.supplier;
      }
    }

    return { ok: true, data: nextData };
  }

  if (eventType === "expense") {
    const description = values.description.trim();
    if (!description) {
      return {
        ok: false,
        error: {
          field: "description",
          messageKey: "validation.enterExpenseDesc",
          fallbackMessage: "Enter an expense description.",
        },
      };
    }

    const amount = parseFiniteNumber(values.amount);
    if (amount === null || amount <= 0) {
      return {
        ok: false,
        error: {
          field: "amount",
          messageKey: "validation.enterAmount",
          fallbackMessage: "Amount must be greater than zero.",
        },
      };
    }

    const currencyResult = validateCurrency(values.currency);
    if (!currencyResult.ok) {
      return currencyResult;
    }

    nextData.description = description;
    nextData.amount = amount;
    nextData.currency = currencyResult.value;

    const category = values.category.trim();
    if (category) {
      nextData.category = category;
    } else {
      delete nextData.category;
    }

    return { ok: true, data: nextData };
  }

  if (eventType === "inventory_adjustment") {
    const item = values.item.trim();
    if (!item) {
      return {
        ok: false,
        error: {
          field: "item",
          messageKey: "validation.enterItem",
          fallbackMessage: "Enter the item name.",
        },
      };
    }

    const quantity = parseFiniteNumber(values.quantity);
    if (quantity === null || quantity === 0) {
      return {
        ok: false,
        error: {
          field: "quantity",
          messageKey: "validation.enterAdjustmentQuantity",
          fallbackMessage:
            "Quantity must be a non-zero number. Use a negative number to decrease stock.",
        },
      };
    }

    const reason = values.reason.trim();
    if (!reason) {
      return {
        ok: false,
        error: {
          field: "reason",
          messageKey: "validation.enterReason",
          fallbackMessage: "Enter a reason for the adjustment.",
        },
      };
    }

    nextData.item = item;
    nextData.quantity = quantity;
    nextData.reason = reason;

    return { ok: true, data: nextData };
  }

  if (eventType === "debt_payment") {
    const customer = values.customer.trim();
    if (!customer) {
      return {
        ok: false,
        error: {
          field: "customer",
          messageKey: "validation.enterCustomer",
          fallbackMessage: "Enter the customer's name.",
        },
      };
    }

    const amount = parseFiniteNumber(values.amount);
    if (amount === null || amount <= 0) {
      return {
        ok: false,
        error: {
          field: "amount",
          messageKey: "validation.enterAmount",
          fallbackMessage: "Amount must be greater than zero.",
        },
      };
    }

    const currencyResult = validateCurrency(values.currency);
    if (!currencyResult.ok) {
      return currencyResult;
    }

    nextData.customer = customer;
    nextData.amount = amount;
    nextData.currency = currencyResult.value;

    const note = values.note.trim();
    if (note) {
      nextData.note = note;
    } else {
      delete nextData.note;
    }

    return { ok: true, data: nextData };
  }

  // customer_debt
  const customer = values.customer.trim();
  if (!customer) {
    return {
      ok: false,
      error: {
        field: "customer",
        messageKey: "validation.enterCustomer",
        fallbackMessage: "Enter the customer's name.",
      },
    };
  }

  const amount = parseFiniteNumber(values.amount);
  if (amount === null || amount <= 0) {
    return {
      ok: false,
      error: {
        field: "amount",
        messageKey: "validation.enterAmount",
        fallbackMessage: "Amount must be greater than zero.",
      },
    };
  }

  const direction = values.direction.trim();
  if (!(DEBT_DIRECTIONS as readonly string[]).includes(direction)) {
    return {
      ok: false,
      error: {
        field: "direction",
        messageKey: "validation.chooseDebtDirection",
        fallbackMessage:
          "Choose whether the customer owes the business or the business owes the customer.",
      },
    };
  }

  const currencyResult = validateCurrency(values.currency);
  if (!currencyResult.ok) {
    return currencyResult;
  }

  nextData.customer = customer;
  nextData.amount = amount;
  nextData.direction = direction;
  nextData.currency = currencyResult.value;

  return { ok: true, data: nextData };
}

/**
 * Extracts the primary human-readable title for a record row.
 */
export function formatRecordPrimaryLabel(record: EventRecord): string {
  const data = record.data ?? {};
  switch (record.event_type) {
    case "sale":
    case "sale_return":
    case "purchase":
    case "inventory_adjustment":
      return readString(data, "item") || "—";
    case "expense":
      return readString(data, "description") || readString(data, "category") || "—";
    case "customer_debt":
    case "debt_payment":
      return readString(data, "customer") || "—";
    default:
      return (
        readString(data, "item") ||
        readString(data, "description") ||
        readString(data, "customer") ||
        "—"
      );
  }
}

export type RecordSecondaryDetail = {
  kind: "customer" | "supplier" | "category" | "direction" | "reason" | "note";
  value: string;
};

/**
 * Extracts optional contextual detail for a record row.
 */
export function extractRecordSecondaryDetail(
  record: EventRecord,
): RecordSecondaryDetail | null {
  const data = record.data ?? {};
  switch (record.event_type) {
    case "sale":
    case "sale_return": {
      const customer = readString(data, "customer");
      return customer ? { kind: "customer", value: customer } : null;
    }
    case "purchase": {
      const supplier = readString(data, "supplier");
      return supplier ? { kind: "supplier", value: supplier } : null;
    }
    case "expense": {
      const category = readString(data, "category");
      return category ? { kind: "category", value: category } : null;
    }
    case "customer_debt": {
      const direction = readString(data, "direction");
      return direction ? { kind: "direction", value: direction } : null;
    }
    case "debt_payment": {
      const note = readString(data, "note");
      return note ? { kind: "note", value: note } : null;
    }
    case "inventory_adjustment": {
      const reason = readString(data, "reason");
      return reason ? { kind: "reason", value: reason } : null;
    }
    default:
      return null;
  }
}

/**
 * Formats record quantity (preserving optional unit if present).
 */
export function formatRecordQuantity(record: EventRecord): string | null {
  const data = record.data ?? {};
  const rawQty = data.quantity;
  const qty =
    typeof rawQty === "number" && Number.isFinite(rawQty)
      ? rawQty
      : typeof rawQty === "string" && rawQty.trim() && Number.isFinite(Number(rawQty))
        ? Number(rawQty)
        : null;

  if (qty === null) {
    return null;
  }

  const formattedNumber =
    record.event_type === "inventory_adjustment" && qty > 0
      ? `+${qty.toLocaleString("en-US")}`
      : qty.toLocaleString("en-US");
  const unit = readString(data, "unit");
  return unit ? `${formattedNumber} ${unit}` : formattedNumber;
}

/**
 * Extracts numeric amount and currency when present on a record.
 */
export function extractRecordAmount(
  record: EventRecord,
): { amount: number; currency: string } | null {
  if (record.event_type === "inventory_adjustment") {
    return null;
  }
  const data = record.data ?? {};
  const rawAmount = data.amount;
  const amount =
    typeof rawAmount === "number" && Number.isFinite(rawAmount)
      ? rawAmount
      : typeof rawAmount === "string" &&
          rawAmount.trim() &&
          Number.isFinite(Number(rawAmount))
        ? Number(rawAmount)
        : null;

  if (amount === null) {
    return null;
  }

  return {
    amount,
    currency: readCurrency(data),
  };
}

/**
 * Extracts the display date (prefers business `data.date`, falls back to `created_at` date).
 */
export function extractRecordDate(record: EventRecord): string | null {
  const dataDate = readString(record.data ?? {}, "date");
  if (dataDate) {
    return dataDate;
  }
  if (typeof record.created_at === "string" && record.created_at.trim()) {
    const trimmed = record.created_at.trim();
    if (isValidIsoDate(trimmed)) {
      return trimmed;
    }
    const parsedMs = Date.parse(trimmed);
    if (Number.isFinite(parsedMs)) {
      return formatBusinessDate(new Date(parsedMs));
    }
    const isoPrefix = trimmed.slice(0, 10);
    if (isValidIsoDate(isoPrefix)) {
      return isoPrefix;
    }
    return trimmed;
  }
  return null;
}
