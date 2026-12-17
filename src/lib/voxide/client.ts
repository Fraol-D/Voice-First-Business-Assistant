/**
 * Voxide Voice AI Client — Capability Registration
 *
 * This module initializes the Voxide SDK client and registers six voice
 * capabilities that map directly to the backend API contract:
 *
 *   5 mutating "record" actions → POST /api/v1/events
 *   1 read-only "query" action  → POST /api/v1/query
 *
 * Design principles (from the API contract):
 *   - Handlers are intentionally thin: they call the existing API client.
 *   - The backend owns validation, business rules, and persistence.
 *   - Handlers return the API client's result, including clarification.
 *   - If the backend needs clarification, Voxide's model asks and retries.
 *
 * @see API_CONTRACT.md  — full backend contract
 * @see voxide_capability.md — capability registration spec
 * @see voxide_integration.md — SDK integration guide
 */

import {
  VoxideClient,
  type VoxideAction,
  type VoxideActionConfig,
} from "@voxide/react";
import {
  createEvent,
  generateIdempotencyKey,
  queryBusiness,
} from "@/lib/api/client";
import type { EventType } from "@/lib/api/types";
import {
  MVP_BUSINESS_ID,
  VOXIDE_ENABLED,
} from "@/lib/config";
import { getActiveLocale, formatTranslation as t } from "@/lib/i18n";

// ---------------------------------------------------------------------------
// Client initialisation
// ---------------------------------------------------------------------------

/**
 * Publishable key from the environment. No placeholder: without a real key
 * the widget stays unmounted and the rest of the app keeps working.
 */
const publicKey = process.env.NEXT_PUBLIC_VOXIDE_PUBLIC_KEY?.trim();

/**
 * Shared client when a real key is configured. Null leaves voice disabled.
 */
export const ai: VoxideClient | null = publicKey
  ? VOXIDE_ENABLED
    ? new VoxideClient({
        publicKey,
        ui: {
          launcherMode: "voice-orb",
          visualizer: "orb",
          position: "bottom-right",
          launcherSize: "sm",
        },
      })
    : null
  : null;

/** Same currency choices as the event form. Omitted voice currency uses ETB. */
const CURRENCIES = ["ETB", "USD"] as const;
const DEFAULT_CURRENCY = "ETB";
const DEBT_DIRECTIONS = ["owed_to_business", "owed_by_business"] as const;

// ---------------------------------------------------------------------------
// Shared handler helpers
// ---------------------------------------------------------------------------

/**
 * Returns the current business ID.
 *
 * Sourced from the existing app config (`MVP_BUSINESS_ID`) rather than
 * inventing new state — per the capability registration spec.
 */
function getBusinessId(): string {
  return MVP_BUSINESS_ID;
}

/**
 * Returns the current interaction language.
 *
 * Sourced from the active locale selection ("en" | "am").
 */
function getLanguage(): string {
  return getActiveLocale();
}

function asText(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

function currencyOf(value: unknown): string {
  const text = asText(value)?.toUpperCase();
  if (text && (CURRENCIES as readonly string[]).includes(text)) {
    return text;
  }
  return DEFAULT_CURRENCY;
}

function directionOf(
  value: unknown,
): (typeof DEBT_DIRECTIONS)[number] | null {
  const text = asText(value);
  if (text && (DEBT_DIRECTIONS as readonly string[]).includes(text)) {
    return text as (typeof DEBT_DIRECTIONS)[number];
  }
  return null;
}

function withDate(
  data: Record<string, string | number | null>,
  value: unknown,
): Record<string, string | number | null> {
  const date = asText(value);
  if (date) {
    data.date = date;
  }
  return data;
}

function missingFields(fields: string[], message: string) {
  return {
    ok: false as const,
    kind: "clarification" as const,
    message,
    missing_fields: fields,
  };
}

function stableArgsFingerprint(args: Record<string, unknown>): string {
  const keys = Object.keys(args).sort();
  const normalized: Record<string, unknown> = {};
  for (const key of keys) {
    normalized[key] = args[key];
  }
  try {
    return JSON.stringify(normalized);
  } catch {
    return "";
  }
}

function defaultConfirmPrompt(message: string): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  return window.confirm(message);
}

function confirmationDetail(
  actionName: string,
  args: Record<string, unknown>,
): string {
  const currency = currencyOf(args.currency);
  if (actionName === "recordSale") {
    return [
      `${t("voxide.item")}: ${asText(args.item) ?? args.item}`,
      `${t("voxide.quantity")}: ${asNumber(args.quantity) ?? args.quantity}`,
      `${t("voxide.amount")}: ${asNumber(args.amount) ?? args.amount}`,
      `${t("voxide.currency")}: ${currency}`,
      asText(args.customer) ? `${t("voxide.customer")}: ${asText(args.customer)}` : null,
    ]
      .filter((line): line is string => Boolean(line))
      .join("\n");
  }
  if (actionName === "recordExpense") {
    return [
      `${t("voxide.description")}: ${asText(args.description) ?? args.description}`,
      `${t("voxide.amount")}: ${asNumber(args.amount) ?? args.amount}`,
      `${t("voxide.currency")}: ${currency}`,
    ].join("\n");
  }
  if (actionName === "recordPurchase") {
    return [
      `${t("voxide.item")}: ${asText(args.item) ?? args.item}`,
      `${t("voxide.quantity")}: ${asNumber(args.quantity) ?? args.quantity}`,
      `${t("voxide.amount")}: ${asNumber(args.amount) ?? args.amount}`,
      `${t("voxide.currency")}: ${currency}`,
      asText(args.supplier) ? `${t("voxide.supplier")}: ${asText(args.supplier)}` : null,
    ]
      .filter((line): line is string => Boolean(line))
      .join("\n");
  }
  if (actionName === "recordAdjustment") {
    const quantity = asNumber(args.quantity);
    const effect =
      quantity === null
        ? ""
        : quantity > 0
          ? t("voxide.increasesStock")
          : quantity < 0
            ? t("voxide.decreasesStock")
            : t("voxide.noStockChange");
    return [
      `${t("voxide.item")}: ${asText(args.item) ?? args.item}`,
      `${t("voxide.quantity")}: ${quantity ?? args.quantity}${effect}`,
      `${t("voxide.reason")}: ${asText(args.reason) ?? t("voxide.none")}`,
    ].join("\n");
  }
  if (actionName === "recordDebt") {
    return [
      `${t("voxide.customer")}: ${asText(args.customer) ?? args.customer}`,
      `${t("voxide.amount")}: ${asNumber(args.amount) ?? args.amount}`,
      `${t("voxide.currency")}: ${currency}`,
      `${t("voxide.direction")}: ${asText(args.direction) ?? args.direction}`,
    ].join("\n");
  }
  return "";
}

export interface VoxideBindingsDeps {
  createEventFn?: typeof createEvent;
  queryBusinessFn?: typeof queryBusiness;
  confirmFn?: (message: string) => boolean | Promise<boolean>;
  generateKeyFn?: () => string;
  getBusinessIdFn?: () => string;
  getLanguageFn?: () => string;
}

type PreparedRecordEvent =
  | {
      ok: true;
      eventType: EventType;
      data: Record<string, string | number | null>;
    }
  | {
      ok: false;
      clarification: ReturnType<typeof missingFields>;
    };

/**
 * Builds the confirmation handler and six Voxide capabilities with
 * defense-in-depth guards:
 *   - Every record* handler requires confirmation for THAT invocation (reusing
 *     a single-use receipt when the SDK already ran onConfirmation so the user
 *     is never prompted twice, and prompting directly if the handler was
 *     invoked without prior SDK confirmation).
 *   - An in-flight lock prevents double triggers from posting twice.
 *   - Every persisted invocation sends a unique Idempotency-Key header.
 */
export function createVoxideBindings(deps: VoxideBindingsDeps = {}) {
  const createEventFn = deps.createEventFn ?? createEvent;
  const queryBusinessFn = deps.queryBusinessFn ?? queryBusiness;
  const confirmFn = deps.confirmFn ?? defaultConfirmPrompt;
  const generateKeyFn = deps.generateKeyFn ?? generateIdempotencyKey;
  const getBusinessIdFn = deps.getBusinessIdFn ?? getBusinessId;
  const getLanguageFn = deps.getLanguageFn ?? getLanguage;

  type ConfirmationReceipt = {
    actionName: string;
    args: Record<string, unknown>;
    fingerprint: string;
  };

  let sdkConfirmationReceipt: ConfirmationReceipt | null = null;
  let recordInFlight = false;

  function buildConfirmationMessage(
    actionName: string,
    description: string,
    args: Record<string, unknown>,
  ): string {
    const detail = confirmationDetail(actionName, args);
    return detail
      ? t("voxide.confirmRecordPrompt", { detail })
      : t("voxide.confirmActionPrompt", { action: description });
  }

  /**
   * SDK default confirmation only shows the action description.
   * This handler shows the values that will be recorded. `dangerous: true`
   * still turns confirmation on; this only replaces the prompt text.
   */
  async function confirmRecord(
    action: Pick<VoxideAction, "name" | "description">,
    args: Record<string, unknown>,
  ): Promise<boolean> {
    sdkConfirmationReceipt = null;
    if (recordInFlight) {
      return false;
    }
    const message = buildConfirmationMessage(
      action.name,
      action.description,
      args,
    );
    const approved = Boolean(await confirmFn(message));
    if (approved) {
      sdkConfirmationReceipt = {
        actionName: action.name,
        args,
        fingerprint: stableArgsFingerprint(args),
      };
    }
    return approved;
  }

  function consumeSdkConfirmation(
    actionName: string,
    params: Record<string, unknown>,
  ): boolean {
    const receipt = sdkConfirmationReceipt;
    sdkConfirmationReceipt = null;
    if (!receipt || receipt.actionName !== actionName) {
      return false;
    }
    return (
      receipt.args === params ||
      receipt.fingerprint === stableArgsFingerprint(params)
    );
  }

  /**
   * Submits a business event through the shared API client with an
   * invocation-scoped Idempotency-Key.
   */
  function submitEvent(
    eventType: EventType,
    data: Record<string, string | number | null>,
    idempotencyKey: string,
  ) {
    return createEventFn(
      {
        business_id: getBusinessIdFn(),
        language: getLanguageFn(),
        event_type: eventType,
        data,
      },
      undefined,
      { idempotencyKey },
    );
  }

  /** Submits a natural-language query through the shared API client. */
  function submitQuery(query: string) {
    return queryBusinessFn({
      business_id: getBusinessIdFn(),
      language: getLanguageFn(),
      query,
    });
  }

  async function executeConfirmedRecord(
    actionName: string,
    description: string,
    params: Record<string, unknown>,
    prepare: (input: Record<string, unknown>) => PreparedRecordEvent,
  ) {
    const confirmedBySdk = consumeSdkConfirmation(actionName, params);

    if (recordInFlight) {
      return {
        ok: false as const,
        kind: "error" as const,
        code: "IN_FLIGHT",
        message: "A record is already being saved. Please wait a moment.",
      };
    }

    const prepared = prepare(params);
    if (!prepared.ok) {
      return prepared.clarification;
    }

    recordInFlight = true;
    try {
      if (!confirmedBySdk) {
        const approved = Boolean(
          await confirmFn(
            buildConfirmationMessage(actionName, description, params),
          ),
        );
        if (!approved) {
          return {
            ok: false as const,
            kind: "error" as const,
            code: "CANCELLED",
            message: "Recording cancelled by user.",
          };
        }
      }

      const idempotencyKey = generateKeyFn();
      return await submitEvent(prepared.eventType, prepared.data, idempotencyKey);
    } finally {
      recordInFlight = false;
    }
  }

  const capabilities: Record<string, VoxideActionConfig> = {
  // -------------------------------------------------------------------------
  // recordSale — POST /api/v1/events with event_type: "sale"
  //
  // Records a sale of an item. The user speaks something like:
  // "I sold 3 shirts for 900 birr" or "Record a sale of 5 bags to Hana"
  // -------------------------------------------------------------------------
  recordSale: {
    description: "Record a sale of an item to a customer",
    params: {
      item:     { required: true,  type: "string" },
      quantity: { required: true,  type: "number" },
      amount:   { required: true,  type: "number" },
      currency: {
        type: "string",
        enum: [...CURRENCIES],
        description: "ETB or USD. Omit to record ETB, the event form default.",
      },
      customer: { type: "string", sensitive: true },
      date:     {                  type: "string" },  // optional, ISO date
    },
    dangerous: true,
    handler: (params: Record<string, unknown>) =>
      executeConfirmedRecord(
        "recordSale",
        "Record a sale of an item to a customer",
        params,
        (input) => {
          const item = asText(input.item);
          const quantity = asNumber(input.quantity);
          const amount = asNumber(input.amount);
          if (!item || quantity === null || amount === null) {
            return {
              ok: false,
              clarification: missingFields(
                [
                  !item ? "item" : "",
                  quantity === null ? "quantity" : "",
                  amount === null ? "amount" : "",
                ].filter(Boolean),
                "A sale needs an item, quantity, and amount.",
              ),
            };
          }
          return {
            ok: true,
            eventType: "sale",
            data: withDate(
              {
                item,
                quantity,
                amount,
                currency: currencyOf(input.currency),
                customer: asText(input.customer),
              },
              input.date,
            ),
          };
        },
      ),
  },

  // -------------------------------------------------------------------------
  // recordExpense — POST /api/v1/events with event_type: "expense"
  //
  // Records a business expense. The user speaks something like:
  // "I spent 2000 birr on transportation" or "Record 500 birr expense for rent"
  // -------------------------------------------------------------------------
  recordExpense: {
    description: "Record a business expense",
    params: {
      description: { required: true,  type: "string" },
      amount:      { required: true,  type: "number" },
      currency: {
        type: "string",
        enum: [...CURRENCIES],
        description: "ETB or USD. Omit to record ETB, the event form default.",
      },
      category:    {                  type: "string" },  // optional
      date:        {                  type: "string" },  // optional, ISO date
    },
    dangerous: true,
    handler: (params: Record<string, unknown>) =>
      executeConfirmedRecord(
        "recordExpense",
        "Record a business expense",
        params,
        (input) => {
          const description = asText(input.description);
          const amount = asNumber(input.amount);
          if (!description || amount === null) {
            return {
              ok: false,
              clarification: missingFields(
                [
                  !description ? "description" : "",
                  amount === null ? "amount" : "",
                ].filter(Boolean),
                "An expense needs a description and an amount.",
              ),
            };
          }
          return {
            ok: true,
            eventType: "expense",
            data: withDate(
              {
                description,
                amount,
                currency: currencyOf(input.currency),
                category: asText(input.category),
              },
              input.date,
            ),
          };
        },
      ),
  },

  // -------------------------------------------------------------------------
  // recordPurchase — POST /api/v1/events with event_type: "purchase"
  //
  // Records a purchase of stock/supplies. The user speaks something like:
  // "I bought 20 shirts for 8000 birr" or "Purchased 50 bags from Kebede"
  // -------------------------------------------------------------------------
  recordPurchase: {
    description: "Record a purchase of stock or supplies from a supplier",
    params: {
      item:     { required: true,  type: "string" },
      quantity: { required: true,  type: "number" },
      amount:   { required: true,  type: "number" },
      currency: {
        type: "string",
        enum: [...CURRENCIES],
        description: "ETB or USD. Omit to record ETB, the event form default.",
      },
      supplier: { type: "string", sensitive: true },
      date:     {                  type: "string" },  // optional, ISO date
    },
    dangerous: true,
    handler: (params: Record<string, unknown>) =>
      executeConfirmedRecord(
        "recordPurchase",
        "Record a purchase of stock or supplies from a supplier",
        params,
        (input) => {
          const item = asText(input.item);
          const quantity = asNumber(input.quantity);
          const amount = asNumber(input.amount);
          if (!item || quantity === null || amount === null) {
            return {
              ok: false,
              clarification: missingFields(
                [
                  !item ? "item" : "",
                  quantity === null ? "quantity" : "",
                  amount === null ? "amount" : "",
                ].filter(Boolean),
                "A purchase needs an item, quantity, and amount.",
              ),
            };
          }
          return {
            ok: true,
            eventType: "purchase",
            data: withDate(
              {
                item,
                quantity,
                amount,
                currency: currencyOf(input.currency),
                supplier: asText(input.supplier),
              },
              input.date,
            ),
          };
        },
      ),
  },

  // -------------------------------------------------------------------------
  // recordAdjustment — POST /api/v1/events with event_type: "inventory_adjustment"
  //
  // Adjusts inventory for an item. Positive quantity increases stock,
  // negative decreases it. The user speaks something like:
  // "2 shirts were damaged" or "Add 10 bags to inventory"
  // -------------------------------------------------------------------------
  recordAdjustment: {
    description:
      "Adjust inventory quantity for an item. A positive quantity increases stock. A negative quantity decreases stock. Damage, loss, or spoilage must use a negative quantity.",
    params: {
      item:     { required: true,  type: "string" },
      quantity: {
        required: true,
        type: "number",
        description:
          "Positive quantity increases stock. Negative quantity decreases stock. For damage or loss, send a negative number.",
      },
      reason:   {                  type: "string" },  // optional
      date:     {                  type: "string" },  // optional, ISO date
    },
    dangerous: true,
    handler: (params: Record<string, unknown>) =>
      executeConfirmedRecord(
        "recordAdjustment",
        "Adjust inventory quantity for an item. A positive quantity increases stock. A negative quantity decreases stock. Damage, loss, or spoilage must use a negative quantity.",
        params,
        (input) => {
          const item = asText(input.item);
          const quantity = asNumber(input.quantity);
          if (!item || quantity === null) {
            return {
              ok: false,
              clarification: missingFields(
                [!item ? "item" : "", quantity === null ? "quantity" : ""].filter(
                  Boolean,
                ),
                "An inventory adjustment needs an item and a signed quantity.",
              ),
            };
          }
          const data: Record<string, string | number | null> = { item, quantity };
          const reason = asText(input.reason);
          if (reason) {
            data.reason = reason;
          }
          return {
            ok: true,
            eventType: "inventory_adjustment",
            data: withDate(data, input.date),
          };
        },
      ),
  },

  // -------------------------------------------------------------------------
  // recordDebt — POST /api/v1/events with event_type: "customer_debt"
  //
  // Records a debt relationship. The user speaks something like:
  // "Hana owes me 600 birr" or "I owe Abebe 1200 birr"
  // -------------------------------------------------------------------------
  recordDebt: {
    description:
      "Record money a customer owes the business, or money the business owes a customer",
    params: {
      customer:  { required: true, type: "string", sensitive: true },
      amount:    { required: true,  type: "number" },
      currency: {
        type: "string",
        enum: [...CURRENCIES],
        description: "ETB or USD. Omit to record ETB, the event form default.",
      },
      direction: {
        required: true,
        type: "string",
        enum: [...DEBT_DIRECTIONS],
        description:
          "owed_to_business when the customer owes the business. owed_by_business when the business owes the customer.",
      },
      date:      {                  type: "string" },  // optional, ISO date
    },
    dangerous: true,
    handler: (params: Record<string, unknown>) =>
      executeConfirmedRecord(
        "recordDebt",
        "Record money a customer owes the business, or money the business owes a customer",
        params,
        (input) => {
          const customer = asText(input.customer);
          const amount = asNumber(input.amount);
          const direction = directionOf(input.direction);
          const missing = [
            !customer ? "customer" : "",
            amount === null ? "amount" : "",
            !direction ? "direction" : "",
          ].filter(Boolean);
          if (!customer || amount === null || !direction) {
            return {
              ok: false,
              clarification: missingFields(
                missing,
                "Customer debt needs a customer, an amount, and direction owed_to_business or owed_by_business.",
              ),
            };
          }
          return {
            ok: true,
            eventType: "customer_debt",
            data: withDate(
              {
                customer,
                amount,
                currency: currencyOf(input.currency),
                direction,
              },
              input.date,
            ),
          };
        },
      ),
  },

  // -------------------------------------------------------------------------
  // queryBusiness — POST /api/v1/query
  //
  // Answers a question about the business. The user speaks something like:
  // "How much did I sell today?" or "Who owes me money?"
  // This is read-only, so dangerous is false (no confirmation prompt).
  // -------------------------------------------------------------------------
  queryBusiness: {
    description:
      "Answer a question about sales, expenses, purchases, inventory, or customer debt",
    params: {
      query: { required: true, type: "string" },
    },
    dangerous: false,
    handler: (params: Record<string, unknown>) => {
      const query = asText(params.query);
      if (!query) {
        return missingFields(["query"], "A business question is required.");
      }
      return submitQuery(query);
    },
  },
  };

  return {
    confirmRecord,
    capabilities,
  };
}

export function registerVoxideCapabilities(
  client: VoxideClient,
  deps?: VoxideBindingsDeps,
) {
  const bindings = createVoxideBindings(deps);
  client.onConfirmation(bindings.confirmRecord);
  client.register(bindings.capabilities);
  return bindings;
}

// ---------------------------------------------------------------------------
// Capability registration
// ---------------------------------------------------------------------------

/**
 * Register all six voice capabilities in a single `ai.register()` call.
 *
 * Action names, param shapes, endpoint routing, and `dangerous` flags are
 * non-negotiable and must stay aligned with the backend's event/query types.
 * See voxide_capability.md § "Non-negotiable" for the full list of constraints.
 *
 * Every `record*` action is `dangerous: true` (prompts user confirmation).
 * `queryBusiness` is `dangerous: false` (read-only, no confirmation needed).
 */
if (ai) {
  registerVoxideCapabilities(ai);
}

// ---------------------------------------------------------------------------
// bindState — intentionally NOT wired up
// ---------------------------------------------------------------------------
//
// Per voxide_capability.md § "bindState — do not add by default":
// None of these six actions need bindState — every one is fully specified by
// what the user says (item, quantity, amount, etc. are all spoken, never
// implied by "that one" or "the current page").
//
// If a future UI adds a selection/view concept that voice commands would need
// to resolve (e.g. a selected inventory row for "mark that one as damaged"),
// bindState should be added at that point — not preemptively.
// ---------------------------------------------------------------------------
