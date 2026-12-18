import type {
  CreateEventRequest,
  DashboardResponse,
  EventFieldChange,
  EventType,
  InterpretContext,
  InterpretationEventData,
  InterpretationResult,
  RecentEventContext,
} from "@/lib/api/types";
import { selectRelevantKnownItems } from "@/lib/assistant/item-context";

export const MAX_KNOWN_ITEMS = 200;
export const MAX_RECENT_ITEMS = 20;

export type InterpretItemHints = {
  knownItems?: readonly string[];
  knownItemsTotal?: number;
  recentItems?: readonly string[];
  recentEvent?: RecentEventContext | null;
};

/**
 * The engine keeps no session. Each follow-up resends this block and context.
 * A clarification response has a question, missing fields, and optional choices.
 */
export type PendingClarification = {
  originalText: string;
  question: string;
  missingFields: string[];
  priorAnswers: string[];
  acceptedAnswers?: string[];
  options?: string[];
};

const CONTINUATION_CLOSING =
  "Resolve the original request using the clarification answer.";

export const DEFAULT_SCOPE_OPTIONS = ["Each", "Total"] as const;
export const DEFAULT_PERIOD_OPTIONS = [
  "Today",
  "This week",
  "This month",
  "All time",
] as const;

export const QUERY_ANSWER_BADGE_KEY = "assistant.answer";
export const RECORDED_EVENT_BADGE_KEY = "assistant.recorded";
export const CANCELLED_BADGE_KEY = "assistant.cancelled";

export type PreparedInterpretation = {
  text: string;
  continues: PendingClarification | null;
  abandonedPending: boolean;
  cancelledPending: boolean;
  context: InterpretContext | null;
};

export type AssistantTurnResolution =
  | {
      action: "clarification";
      pending: PendingClarification;
      question: string;
      options: string[];
    }
  | {
      action: "info";
      text: string;
    }
  | {
      action: "busy";
      text: string;
      retryAfterSeconds?: number;
    }
  | {
      action: "await_confirmation";
      eventType: EventType;
      data: InterpretationEventData;
    }
  | {
      action: "await_update_confirmation";
      eventId: string;
      eventType: EventType;
      data: InterpretationEventData;
      changes: Record<string, EventFieldChange>;
      message?: string;
    }
  | {
      action: "bulk_delete";
      scope: string;
      eventTypes: EventType[] | null;
      confirmed: boolean;
    }
  | {
      action: "query";
      query: string;
    };

function textField(data: InterpretationEventData, key: string): string | null {
  const value = data[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function numberField(data: InterpretationEventData, key: string): number | null {
  const value = data[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Date is intentionally not required. An omitted date lets the backend apply
 * the current business date in Africa/Addis_Ababa.
 */
export function isTextEventReady(
  eventType: EventType,
  data: InterpretationEventData,
): boolean {
  if (
    eventType === "sale" ||
    eventType === "purchase" ||
    eventType === "sale_return"
  ) {
    const quantity = numberField(data, "quantity");
    const amount = numberField(data, "amount");
    return (
      textField(data, "item") !== null &&
      quantity !== null &&
      quantity > 0 &&
      amount !== null &&
      amount > 0
    );
  }

  if (eventType === "expense") {
    const amount = numberField(data, "amount");
    return (
      textField(data, "description") !== null &&
      amount !== null &&
      amount > 0
    );
  }

  if (eventType === "inventory_adjustment") {
    const quantity = numberField(data, "quantity");
    return textField(data, "item") !== null && quantity !== null && quantity !== 0;
  }

  if (eventType === "debt_payment") {
    const amount = numberField(data, "amount");
    return (
      textField(data, "customer") !== null &&
      amount !== null &&
      amount > 0
    );
  }

  const amount = numberField(data, "amount");
  return (
    textField(data, "customer") !== null &&
    amount !== null &&
    amount > 0 &&
    textField(data, "direction") !== null
  );
}

export function normalizeUtterance(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/\bwhat's\b/g, "what is")
    .replace(/\bwhats\b/g, "what is")
    .replace(/\bhow's\b/g, "how is")
    .replace(/\bhows\b/g, "how is")
    .replace(/\bwho's\b/g, "who is")
    .replace(/\bwhos\b/g, "who is")
    .replace(/\bwhere's\b/g, "where is")
    .replace(/\bwheres\b/g, "where is")
    .replace(/\bwhen's\b/g, "when is")
    .replace(/\bwhens\b/g, "when is")
    .replace(/\bi'm\b/g, "i am")
    .replace(/\bit's\b/g, "it is")
    .replace(/\bthat's\b/g, "that is")
    .replace(/\s+/g, " ")
    .trim();
}

const BUSINESS_QUERY_NOUN_PHRASE_RE =
  /^(?:(?:my|our|the)\s+)?(?:business\s+)?summary(?:\s+(?:for\s+)?(?:today|tonight|yesterday|this\s+week|the\s+week|last\s+week|this\s+month|the\s+month|last\s+month|all[\s-]+time|overall|so\s+far))?$|^(?:sales|expenses?|spending|purchases?)\s+summary(?:\s+(?:for\s+)?(?:today|tonight|yesterday|this\s+week|the\s+week|last\s+week|this\s+month|the\s+month|last\s+month|all[\s-]+time|overall|so\s+far))?$|^(?:(?:my|our)\s+(?:total\s+)?|total\s+)(?:sales|expenses|spending|purchases|revenue|profit|debts?|inventory|stock)(?:\s+(?:for\s+)?(?:today|tonight|yesterday|this\s+week|the\s+week|last\s+week|this\s+month|the\s+month|last\s+month|all[\s-]+time|overall|so\s+far))?$/;

function isBusinessQuery(normalized: string): boolean {
  const cleaned = normalized
    .replace(/[.!?]+$/g, "")
    .replace(/,?\s+please$/g, "")
    .trim();

  if (
    /\bhow much did i\b/.test(normalized) ||
    /\bhow many did i\b/.test(normalized) ||
    /\bhow much have i\b/.test(normalized) ||
    /\bhow many have i\b/.test(normalized) ||
    /\bwhat did i (sell|buy|spend|pay|make)\b/.test(normalized) ||
    /\bwho owes\b/.test(normalized) ||
    /\bwhat do i owe\b/.test(normalized) ||
    /\bwhat (?:is|are) my\b/.test(normalized) ||
    /\bhow (?:is|are) my\b/.test(normalized)
  ) {
    return true;
  }

  if (
    /^(?:please\s+)?(?:show(?:\s+me)?|list|tell\s+me|say|give(?:\s+me)?|check|view)\b/.test(
      cleaned,
    ) &&
    /\b(sales|expenses|spending|purchases|summary|inventory|stock|debts?|profit|revenue)\b/.test(
      cleaned,
    )
  ) {
    return true;
  }

  if (
    /^(how|what|who|where|when|which)\b/.test(cleaned) &&
    /\b(sales|expenses|spending|purchases|summary|inventory|stock|debts?|profit|revenue)\b/.test(
      cleaned,
    )
  ) {
    return true;
  }

  if (/\bhow much\b.*\b(sell|sold|spend|spent|make|made|owe)\b/.test(normalized)) {
    return true;
  }

  if (/\bhow many\b.*\b(sell|sold|left|have|stock)\b/.test(normalized)) {
    return true;
  }

  if (BUSINESS_QUERY_NOUN_PHRASE_RE.test(cleaned)) {
    return true;
  }

  return false;
}

function isSocialOrChatter(normalized: string): boolean {
  return (
    /^(hi|hello|hey|yo|sup|thanks|thank you|ok|okay|cool|good morning|good afternoon|good evening|good night)\b/.test(
      normalized,
    ) ||
    /\bwhat is up\b/.test(normalized) ||
    /\bhow are you\b/.test(normalized) ||
    /\bwho are you\b/.test(normalized) ||
    /\bhow is it going\b/.test(normalized) ||
    /\bwhat are you doing\b/.test(normalized)
  );
}

function isQuestionStarter(normalized: string): boolean {
  return /^(how|what|who|where|when|why|which|can you|could you|would you|do you)\b/.test(
    normalized,
  );
}

function isOpenQuestion(normalized: string): boolean {
  return normalized.endsWith("?") || isQuestionStarter(normalized);
}

function isCorrection(normalized: string): boolean {
  return (
    /\b(actually|correction|instead|rather)\b/.test(normalized) ||
    /\b(make it|change it|it was|it is now)\b/.test(normalized) ||
    /^(no|nope|wrong)\b/.test(normalized)
  );
}

const POLITE_PREFIX_RE =
  /^(?:(?:okay|ok|yes|yeah|yep|sure|alright|right|cool|thanks|thank you)\s*[,!:.]?\s+)+/;

const CANCEL_COMMAND_RE =
  /^(?:(?:ok|okay|no|nope)\s*[,!:.]?\s+)?(?:cancel(?:\s+(?:it|this|that|please))?|never\s*mind(?:\s+please)?|stop(?:\s+(?:it|this|that|please))?|forget\s+(?:it|this|that)|abort|start\s+over|ሰርዝ)$/;

const SCOPE_ANSWER_RE =
  /^(?:(?:it is|it was|that is|that was|(?:the )?(?:price|cost|amount) (?:is|was))\s+)?(?:(?:for )?each(?:\s+(?:one|[a-z]+))?|apiece|a piece|per\s+(?!the\b|our\b|a\b|an\b|this\b|that\b|my\b|your\b)[a-z]+(?:\s+of\s+[a-z]+)?|(?:the |a )?unit (?:price|cost)|(?:the )?total(?:\s+(?:amount|price|cost))?(?:\s+for all(?:\s+\S+){0,3})?|in total|all together|altogether|for all(?:\s+\S+){0,3}|for both(?:\s+\S+){0,3}|all of them|combined)$/;

export function isCancelCommand(text: string): boolean {
  const normalized = normalizeUtterance(text).replace(/[.!?]+$/g, "").trim();
  if (!normalized) return false;
  return CANCEL_COMMAND_RE.test(normalized);
}

export function isScopeAnswer(text: string): boolean {
  const normalized = normalizeUtterance(text);
  if (!normalized) return false;
  const stripped = normalized
    .replace(POLITE_PREFIX_RE, "")
    .replace(/[.!?]+$/g, "")
    .replace(/,?\s+please$/g, "")
    .trim();
  if (!stripped) return false;
  return SCOPE_ANSWER_RE.test(stripped);
}

function normalizeOptions(
  options: readonly string[] | null | undefined,
): string[] {
  if (!Array.isArray(options)) return [];
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const option of options) {
    if (typeof option !== "string") continue;
    const trimmed = option.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(trimmed);
  }
  return cleaned;
}

export function isScopeClarification(clarification: {
  question: string;
  missing_fields?: readonly string[];
  missingFields?: readonly string[];
}): boolean {
  const fields = clarification.missing_fields ?? clarification.missingFields ?? [];
  if (fields.some((field) => field.trim().toLowerCase() === "amount_scope")) {
    return true;
  }
  const q = normalizeUtterance(clarification.question);
  const hasTotalCue = /\b(total|for all)\b/.test(q);
  const hasUnitCue = /\b(each|per\s+[a-z]+|unit\s+price)\b/.test(q);
  return hasTotalCue && hasUnitCue;
}

const INFORMATIONAL_INTENT_PATTERNS: readonly RegExp[] = [
  /^hi!\s+i['’]m meri\b/i,
  /profit calculation is not supported/i,
  /^please send one request at a time\b/i,
  /^please state a sale,\s*purchase,\s*expense\b/i,
];

/**
 * Identifies rate-limited / provider-busy replies returned on the clarification
 * wire shape with `reply_kind: "busy"`. These must never create a pending
 * clarification state.
 */
export function isBusyReply(reply: {
  reply_kind?: string | null;
}): boolean {
  return reply.reply_kind === "busy";
}

/**
 * Identifies informational engine replies returned on the clarification wire
 * shape: either explicitly tagged with `reply_kind: "info"`, or matching the
 * known informational messages with `missing_fields: ["intent"]` when talking
 * to an un-upgraded engine.
 */
export function isInformationalReply(reply: {
  question: string;
  missing_fields?: readonly string[];
  missingFields?: readonly string[];
  reply_kind?: string | null;
}): boolean {
  if (reply.reply_kind === "busy") {
    return false;
  }
  if (reply.reply_kind === "info") {
    return true;
  }

  const fields = (reply.missing_fields ?? reply.missingFields ?? [])
    .map((field) => field.trim().toLowerCase())
    .filter(Boolean);
  if (fields.length !== 1 || fields[0] !== "intent") {
    return false;
  }

  const text = reply.question.trim();
  if (!text) {
    return false;
  }

  return INFORMATIONAL_INTENT_PATTERNS.some((pattern) => pattern.test(text));
}

export function isPeriodClarification(clarification: {
  missing_fields?: readonly string[];
  missingFields?: readonly string[];
}): boolean {
  const fields = clarification.missing_fields ?? clarification.missingFields ?? [];
  return fields.some((field) => field.trim().toLowerCase() === "period");
}

export function isBulkDeleteConfirmationClarification(clarification: {
  missing_fields?: readonly string[];
  missingFields?: readonly string[];
}): boolean {
  const fields = clarification.missing_fields ?? clarification.missingFields ?? [];
  return fields.some(
    (field) => field.trim().toLowerCase() === "bulk_delete_confirmation",
  );
}

const BULK_WIPE_VERB_EVERYTHING_RE =
  /\b(?:delete|clear|wipe|erase|remove|purge|reset|drop|flush)\s+(?:all\s+(?:of\s+)?)?(?:everything|all\s+data|all\s+records|my\s+data|our\s+data|the\s+data|my\s+records|our\s+records|the\s+records|my\s+account|the\s+account|this\s+business|my\s+business)\b/;

const BULK_WIPE_ALL_SCOPE_RE =
  /\b(?:delete|clear|wipe|erase|remove|purge|reset|drop|flush)\s+(?:all(?:\s+of)?(?:\s+(?:my|our|the))?|(?:my|our|the)\s+(?:entire|whole))\s+(?:records?|data|entries|events?|transactions?|history|sales?|sale\s+returns?|returns?|expenses?|spending|purchases?|inventory|stock|debts?|customer\s+debts?|debt\s+payments?|payments?)\b/;

const BULK_WIPE_SHORT_ALL_RE =
  /^(?:please\s+)?(?:delete|clear|wipe|erase|remove|purge|reset)\s+(?:all|everything)\b/;

const BULK_WIPE_AMHARIC_RE =
  /ሁሉንም.*(?:ሰርዝ|አጥፋ|አስወግድ|አጽዳ)|(?:ሰርዝ|አጥፋ|አስወግድ|አጽዳ).*ሁሉንም|(?:መዝገቦቼን|ዳታዬን|ዳታውን|መረጃዬን)\s+ሁሉ\s+(?:ሰርዝ|አጥፋ|አጽዳ)/;

function isBulkWipeUtterance(normalized: string): boolean {
  return (
    BULK_WIPE_VERB_EVERYTHING_RE.test(normalized) ||
    BULK_WIPE_ALL_SCOPE_RE.test(normalized) ||
    BULK_WIPE_SHORT_ALL_RE.test(normalized) ||
    BULK_WIPE_AMHARIC_RE.test(normalized)
  );
}

const BULK_DELETE_CONFIRM_RE =
  /^(?:(?:yes|yeah|yep|yup|sure|ok|okay|confirm|confirmed|proceed|go\s+ahead|do\s+it|አዎ|አዎን)(?:[\s,!:.-]+(?:please|confirm|confirmed|proceed|go\s+ahead|do\s+it|(?:delete|clear|wipe|erase|remove|purge|reset)\b.*|ሁሉንም.*|ሰርዝ|አጥፋ))?|(?:please\s+)?(?:confirm(?:\s+(?:delete|deletion|wipe|reset|all))?|delete\s+all(?:\s+.*)?|wipe\s+all(?:\s+.*)?|clear\s+all(?:\s+.*)?|አረጋግጥ|ቀጥል))$/;

const BULK_DELETE_DECLINE_RE =
  /^(?:(?:no|nope|nah|never\s*mind|cancel|abort|stop|don't|do\s+not|dont|forget\s+(?:it|this|that)|keep\s+(?:them|it|all|everything|my\s+records?|my\s+data|my\s+sales?|my\s+expenses?)|አይ|አይደለም|ተወው|ይቅር|አታጥፋ|አትሰርዝ|ይቆይ|ሰርዝ)(?:[\s,!:.-]+(?:thanks|thank\s+you|please|cancel|abort|stop|never\s*mind|don't|do\s+not|dont|delete(?:\s+(?:them|it|anything|all))?|keep\s+(?:them|it|all|everything|my\s+records?|my\s+data)|it|this|that|አታጥፋ|አትሰርዝ|ተወው|ይቅር))*)$/;

function isBulkDeleteConfirmationReply(normalized: string): boolean {
  const cleaned = normalized.replace(/[.!?]+$/g, "").trim();
  if (!cleaned) return false;
  return (
    BULK_DELETE_CONFIRM_RE.test(cleaned) ||
    BULK_DELETE_DECLINE_RE.test(cleaned)
  );
}

const BULK_DELETE_SCOPE_PATTERNS: ReadonlyArray<{
  type: EventType;
  pattern: RegExp;
}> = [
  {
    type: "sale_return",
    pattern: /\b(?:sale\s+returns?|returns?|refunds?)\b|(?:ተመላሽ|መመለሻ)/i,
  },
  {
    type: "debt_payment",
    pattern:
      /\b(?:debt\s+payments?|repayments?|debt\s+collections?)\b|(?:የእዳ\s*ክፍያ|የብድር\s*ክፍያ)/i,
  },
  {
    type: "sale",
    pattern: /\b(?:sales?|sold)\b|(?:ሽያጭ|ሽያጮች|ሽያጮቼን)/i,
  },
  {
    type: "expense",
    pattern: /\b(?:expenses?|spending|costs?)\b|(?:ወጪ|ወጪዎች|ወጪዎቼን)/i,
  },
  {
    type: "purchase",
    pattern: /\b(?:purchases?|restocks?|bought)\b|(?:ግዢ|ግዢዎች|ግዢዎቼን)/i,
  },
  {
    type: "inventory_adjustment",
    pattern:
      /\b(?:inventory(?:\s+adjustments?)?|stock(?:\s+adjustments?)?)\b|(?:ክምችት|እቃ\s*ማስተካከያ)/i,
  },
  {
    type: "customer_debt",
    pattern:
      /\b(?:customer\s+debts?|debts?|credits?|receivables?)\b|(?:እዳ|ዕዳ|ብድር|ዱቤ)/i,
  },
];

const BULK_DELETE_ALL_EXPLICIT_RE =
  /\b(?:everything|all\s+(?:of\s+)?(?:my\s+|our\s+|the\s+)?(?:records?|data|entries|events?|transactions?|history)|my\s+(?:data|records?)|all\s+data)\b|ሁሉንም\s*(?:መዝገቦች|ዳታ|መረጃ)|(?:መዝገቦቼን|ዳታዬን|ዳታውን)\s+ሁሉ/i;

function matchBulkDeleteTypes(text: string): EventType[] {
  const normalized = normalizeUtterance(text);
  if (!normalized) return [];

  let remaining = normalized;
  const matched: EventType[] = [];

  for (const entry of BULK_DELETE_SCOPE_PATTERNS) {
    if (entry.pattern.test(remaining)) {
      matched.push(entry.type);
      remaining = remaining.replace(
        new RegExp(entry.pattern.source, "gi"),
        " ",
      );
    }
  }
  return matched;
}

export function inferBulkDeleteScope(
  originalText: string,
  question?: string,
): { scope: string; types?: EventType[] } {
  const originalMatches = matchBulkDeleteTypes(originalText);
  if (originalMatches.length === 1) {
    return { scope: originalMatches[0], types: [originalMatches[0]] };
  }
  if (originalMatches.length > 1) {
    return { scope: "all" };
  }

  const normalizedOriginal = normalizeUtterance(originalText);
  if (
    normalizedOriginal &&
    BULK_DELETE_ALL_EXPLICIT_RE.test(normalizedOriginal)
  ) {
    return { scope: "all" };
  }

  if (question) {
    const questionMatches = matchBulkDeleteTypes(question);
    if (questionMatches.length === 1) {
      return { scope: questionMatches[0], types: [questionMatches[0]] };
    }
  }

  return { scope: "all" };
}

function bulkDeleteScopeNoun(scope?: string): string {
  const normalized = (scope ?? "").trim().toLowerCase();
  if (!normalized || normalized === "all" || normalized === "records") {
    return "";
  }
  switch (normalized) {
    case "sale":
    case "sales":
      return "sales";
    case "sale_return":
    case "sale_returns":
    case "return":
    case "returns":
      return "sale return";
    case "expense":
    case "expenses":
      return "expense";
    case "purchase":
    case "purchases":
      return "purchase";
    case "inventory_adjustment":
    case "inventory":
    case "stock":
      return "inventory";
    case "customer_debt":
    case "debt":
    case "debts":
      return "debt";
    case "debt_payment":
    case "debt_payments":
      return "debt payment";
    default:
      return normalized.replace(/_/g, " ");
  }
}

export function formatBulkDeleteConfirmationQuestion(
  baseQuestion: string,
  activeCount: number,
  scope?: string,
): string {
  const safeCount =
    Number.isFinite(activeCount) && activeCount > 0
      ? Math.trunc(activeCount)
      : 0;
  const scopeNoun = bulkDeleteScopeNoun(scope);
  const recordWord = safeCount === 1 ? "record" : "records";
  const label = scopeNoun
    ? `active ${scopeNoun} ${recordWord}`
    : `active ${recordWord}`;

  if (safeCount === 0) {
    return `You currently have 0 ${label} to delete.`;
  }

  const prefix = `This will delete ${safeCount} ${label}.`;
  const trimmedBase = baseQuestion.trim();
  return trimmedBase ? `${prefix} ${trimmedBase}` : prefix;
}

export function resolveClarificationOptions(clarification: {
  question: string;
  missing_fields?: readonly string[];
  missingFields?: readonly string[];
  options?: readonly string[] | null;
}): string[] {
  const engineOptions = normalizeOptions(clarification.options);
  if (engineOptions.length > 0) {
    return engineOptions;
  }
  if (isPeriodClarification(clarification)) {
    return [...DEFAULT_PERIOD_OPTIONS];
  }
  if (isScopeClarification(clarification)) {
    return [...DEFAULT_SCOPE_OPTIONS];
  }
  return [];
}

const NUMERIC_VALUE_RE = /\b\d+(?:,\d{3})*(?:\.\d+)?\b|\b\d+(?:[.,]\d+)?\b/;

const CURRENCY_OR_SYMBOL_RE =
  /(?:\b(?:birr|etb|usd|dollars?|eur|euros?|gbp|pounds?|kes|shillings?|aed|dirhams?|sar|riyals?|cny|yuan|rmb|cad|aud|chf|jpy|yen)\b|[$€£]|ብር)/;

const EXCHANGE_RATE_PHRASE_RE = /\b(?:exchange\s+rate|fx\s+rate|rate)\b/;

const PERIOD_ANSWER_RE =
  /^(?:(?:for|in|just|from|over|during|since|check|use|show|make\s+it|how\s+about|what\s+about)\s+)?(?:today|tonight|yesterday|tomorrow|(?:this|the|current)\s+(?:week|month|year|quarter)|(?:the\s+)?(?:last|past|previous|next)\s+(?:week|month|year|quarter)|(?:the\s+)?(?:last|past)\s+\d+\s+(?:days?|weeks?|months?|years?)|all[\s-]+time|all\s+of\s+time|overall|so\s+far|total\s+so\s+far|ever|lifetime)$/;

const CONTAINER_QUANTITY_ANSWER_RE =
  /^(?:record(?:\s+it)?\s+as\s+(?:\d+(?:[.,]\d+)?|a\s+dozen|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?:\s+[a-z]+)?|(?:\d+(?:[.,]\d+)?|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|half\s+a)\s+(?:(?:per|in\s+(?:a|an|each)|a)\s+)?(?:crates?|cartons?|box(?:es)?|packs?|packets?|cases?|bags?|sacks?|bundles?|dozens?|pairs?|bottles?|cans?|pcs|pieces?|units?|each|total))$/;

const NEW_TRANSACTION_ACTION_RE =
  /^(?:(?:i|we)\s+)?(?:just\s+|also\s+)?(?:sold|bought|spent|paid|lost)\s+(?:\d+(?:[.,]\d+)?|(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|half\s+a)\s+(?!piece\b|unit\b)[a-z])/;

function isPeriodAnswer(normalized: string): boolean {
  const stripped = stripPoliteWrapper(normalized);
  if (!stripped) return false;
  return PERIOD_ANSWER_RE.test(stripped);
}

function isContainerQuantityAnswer(normalized: string): boolean {
  const stripped = stripPoliteWrapper(normalized);
  if (!stripped) return false;
  return CONTAINER_QUANTITY_ANSWER_RE.test(stripped);
}

function stripPoliteWrapper(normalized: string): string {
  return normalized
    .replace(/[.!?]+$/g, "")
    .replace(/,?\s+please$/g, "")
    .replace(POLITE_PREFIX_RE, "")
    .replace(/[.!?]+$/g, "")
    .replace(/,?\s+please$/g, "")
    .trim();
}

function containsOptionPhrase(haystack: string, needle: string): boolean {
  if (!needle) return false;
  if (haystack === needle) return true;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `(?:^|[\\s,.;:!?("'/-])${escaped}(?:$|[\\s,.;:!?)"'/-])`,
  ).test(haystack);
}

function suppliesTransactionFacts(
  normalized: string,
  pending: PendingClarification,
): boolean {
  const missing = pending.missingFields.map((field) => field.toLowerCase());
  if (
    missing.includes("bulk_delete_confirmation") &&
    isBulkDeleteConfirmationReply(normalized)
  ) {
    return true;
  }
  const asksExchangeRate = missing.some((field) =>
    /exchange|rate|currency/.test(field),
  );

  if (/\b\d{4}-\d{2}-\d{2}\b/.test(normalized)) return true;
  if (
    !isQuestionStarter(normalized) &&
    !isBusinessQuery(normalized) &&
    (CURRENCY_OR_SYMBOL_RE.test(normalized) ||
      (EXCHANGE_RATE_PHRASE_RE.test(normalized) &&
        (NUMERIC_VALUE_RE.test(normalized) || asksExchangeRate)))
  ) {
    return true;
  }
  if (isScopeAnswer(normalized)) return true;
  if (
    !isQuestionStarter(normalized) &&
    /\b(each|per unit|unit price|unit cost|a piece|apiece|per\s+(?!the\b|our\b|a\b|an\b|this\b|that\b|my\b|your\b)[a-z]+)\b/.test(
      normalized,
    )
  ) {
    return true;
  }
  if (
    !isQuestionStarter(normalized) &&
    /\b(amount|quantity|qty|unit price|total)\b/.test(normalized) &&
    /\d/.test(normalized)
  ) {
    return true;
  }

  const asksPeriod = missing.some((field) => field === "period");
  if (asksPeriod && !isBusinessQuery(normalized) && isPeriodAnswer(normalized)) {
    return true;
  }

  const asksQuantity = missing.some((field) => /quantity|qty/.test(field));
  if (
    asksQuantity &&
    !isBusinessQuery(normalized) &&
    !isQuestionStarter(normalized) &&
    isContainerQuantityAnswer(normalized)
  ) {
    return true;
  }

  const asksDate = missing.some((field) => field.includes("date"));
  if (
    asksDate &&
    /\b(today|yesterday|tomorrow)\b/.test(normalized) &&
    !isBusinessQuery(normalized) &&
    !isQuestionStarter(normalized)
  ) {
    return true;
  }
  if (/\b(the date is|date is|dated)\b/.test(normalized)) return true;

  const asksNumber =
    missing.some((field) =>
      /amount|quantity|qty|price|unit|scope|exchange|rate|currency/.test(field),
    ) || isScopeClarification(pending);
  if (
    asksNumber &&
    NUMERIC_VALUE_RE.test(normalized) &&
    !isBusinessQuery(normalized) &&
    !isQuestionStarter(normalized)
  ) {
    return true;
  }

  if (
    !isQuestionStarter(normalized) &&
    missing.some((field) => normalized.includes(field.replace(/_/g, " "))) &&
    (/\d/.test(normalized) ||
      CURRENCY_OR_SYMBOL_RE.test(normalized) ||
      /\b(today|yesterday|tomorrow)\b/.test(normalized))
  ) {
    return true;
  }

  const asksItem = missing.some((field) => field === "item");
  if (
    asksItem &&
    !isBusinessQuery(normalized) &&
    !isQuestionStarter(normalized)
  ) {
    const withoutPolite = stripPoliteWrapper(normalized);
    if (withoutPolite.length > 0 && !isSocialOrChatter(withoutPolite)) {
      if (
        /\b(?:new\s+item|keep(?:\s+it)?|keep\s+as\s+new|create\s+new|add\s+as\s+new|first(?:\s+one)?|second(?:\s+one)?|option\s+\d+)\b/.test(
          withoutPolite,
        )
      ) {
        return true;
      }

      const options = pending.options ?? [];
      for (const option of options) {
        const normalizedOption = normalizeUtterance(option);
        if (!normalizedOption) continue;
        const optionCore = normalizedOption
          .replace(/^new\s+item\s*:\s*/i, "")
          .trim();
        if (
          containsOptionPhrase(withoutPolite, normalizedOption) ||
          (optionCore.length >= 2 &&
            containsOptionPhrase(withoutPolite, optionCore))
        ) {
          return true;
        }
      }

      if (
        options.length > 0 &&
        /^(?:yes|yeah|yep|sure|correct|that\s+one|the\s+first|the\s+second)$/.test(
          withoutPolite,
        )
      ) {
        return true;
      }
    }
  }

  const asksCustomer = missing.some((field) => field === "customer");
  if (
    asksCustomer &&
    !isBusinessQuery(normalized) &&
    !isQuestionStarter(normalized)
  ) {
    const withoutPolite = stripPoliteWrapper(normalized);
    if (withoutPolite.length > 0 && !isSocialOrChatter(withoutPolite)) {
      return true;
    }
  }

  return false;
}

function isClearlyDifferentTransaction(
  normalized: string,
  pending: PendingClarification,
): boolean {
  const hasNewItemAction = NEW_TRANSACTION_ACTION_RE.test(normalized);
  const starter =
    hasNewItemAction ||
    /^(?:(?:i|we)\s+(?:just\s+|also\s+)?(?:sold|bought|spent|paid|lost)\b|record\b|add\b|log\b)/.test(
      normalized,
    );
  if (!starter) return false;

  if (
    !hasNewItemAction &&
    /\b(them|it|those|the sale|each|per)\b/.test(normalized) &&
    suppliesTransactionFacts(normalized, pending)
  ) {
    return false;
  }

  if (
    /^(add|record|log)\b/.test(normalized) &&
    suppliesTransactionFacts(normalized, pending) &&
    !/\b(sale|expense|purchase|debt|inventory)\b/.test(normalized)
  ) {
    return false;
  }

  return true;
}

function matchesPendingOption(
  normalized: string,
  pending: PendingClarification,
): boolean {
  const options = pending.options;
  if (!Array.isArray(options) || options.length === 0) {
    return false;
  }
  const stripped = stripPoliteWrapper(normalized);
  for (const option of options) {
    const normalizedOption = normalizeUtterance(option);
    if (!normalizedOption) continue;
    if (normalized === normalizedOption || stripped === normalizedOption) {
      return true;
    }
    const newItemCore = normalizedOption.replace(/^new\s+item\s*:\s*/i, "").trim();
    if (
      newItemCore !== normalizedOption &&
      newItemCore.length > 0 &&
      (normalized === newItemCore || stripped === newItemCore)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * A pending sale must not absorb chatter or a new business question.
 * Contractions such as "what's" are expanded before the check.
 * Messages that supply a missing amount, quantity, price, or date stay attached.
 */
export function isUnrelatedToPending(
  text: string,
  pending: PendingClarification,
): boolean {
  const normalized = normalizeUtterance(text);
  if (!normalized) return false;
  if (matchesPendingOption(normalized, pending)) return false;

  if (isBulkDeleteConfirmationClarification(pending)) {
    if (isBulkDeleteConfirmationReply(normalized)) {
      return false;
    }
    if (isClearlyDifferentTransaction(normalized, pending)) return true;
    if (isBusinessQuery(normalized)) return true;
    if (isSocialOrChatter(normalized)) return true;
    if (isOpenQuestion(normalized)) return true;
    return false;
  }

  if (isBulkWipeUtterance(normalized)) return true;
  if (isClearlyDifferentTransaction(normalized, pending)) return true;
  if (isBusinessQuery(normalized)) return true;
  if (isScopeAnswer(normalized)) return false;
  if (isSocialOrChatter(normalized) && !suppliesTransactionFacts(normalized, pending)) {
    return true;
  }
  if (suppliesTransactionFacts(normalized, pending) || isCorrection(normalized)) {
    return false;
  }
  if (isOpenQuestion(normalized)) return true;
  return false;
}

function singleLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Earlier answers stay inside the one answer line the engine continuation
 * parser accepts. A newline in that line makes the interpreter drop the sale.
 */
function clarificationAnswerLine(answers: string[]): string {
  const parts = answers.map(singleLine).filter((answer) => answer.length > 0);
  return parts
    .map((part, index) => {
      if (index === parts.length - 1) return part;
      return /[.!?]$/.test(part) ? part : `${part}.`;
    })
    .join(" ");
}

export function buildInterpretationText(
  pending: PendingClarification,
  answer: string,
): string {
  return [
    `Original user statement: ${pending.originalText}`,
    `Clarification question: ${pending.question}`,
    `Missing fields: ${pending.missingFields.join(", ")}`,
    `User clarification answer: ${clarificationAnswerLine([
      ...pending.priorAnswers,
      answer,
    ])}`,
    CONTINUATION_CLOSING,
  ].join("\n");
}

export function dedupeItemNames(
  items: readonly string[] | null | undefined,
  max: number = MAX_KNOWN_ITEMS,
): string[] {
  if (!Array.isArray(items) || items.length === 0 || max <= 0) {
    return [];
  }
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of items) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(trimmed);
    if (cleaned.length >= max) break;
  }
  return cleaned;
}

export function mergeKnownItems(
  existing: readonly string[],
  additions: readonly string[],
  max: number = MAX_KNOWN_ITEMS,
): string[] {
  return dedupeItemNames([...existing, ...additions], max);
}

export function recordRecentItem(
  recentItems: readonly string[],
  item: string,
  max: number = MAX_RECENT_ITEMS,
): string[] {
  const trimmed = item.trim();
  if (!trimmed) {
    return dedupeItemNames(recentItems, max);
  }
  return dedupeItemNames([trimmed, ...recentItems], max);
}

export function extractEventItemName(
  request: Pick<CreateEventRequest, "event_type" | "data">,
): string | null {
  if (
    request.event_type !== "sale" &&
    request.event_type !== "sale_return" &&
    request.event_type !== "purchase" &&
    request.event_type !== "inventory_adjustment"
  ) {
    return null;
  }
  const raw = request.data.item;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function extractDashboardInventoryItems(
  dashboard: DashboardResponse | null | undefined,
): string[] {
  const inventory = dashboard?.inventory;
  if (!inventory) return [];
  const primary =
    Array.isArray(inventory.all_items) && inventory.all_items.length > 0
      ? inventory.all_items
      : inventory.items ?? [];
  const secondary = inventory.items ?? [];
  return dedupeItemNames(
    [...primary.map((entry) => entry.item), ...secondary.map((entry) => entry.item)],
    MAX_KNOWN_ITEMS,
  );
}

export function extractDashboardInventoryTotal(
  dashboard: DashboardResponse | null | undefined,
): number | undefined {
  const inventory = dashboard?.inventory;
  if (!inventory) return undefined;
  const items = extractDashboardInventoryItems(dashboard);
  if (
    typeof inventory.total_items === "number" &&
    Number.isFinite(inventory.total_items) &&
    inventory.total_items >= 0
  ) {
    return Math.max(Math.trunc(inventory.total_items), items.length);
  }
  return items.length;
}

function pendingItemOptions(
  pending: PendingClarification | null,
  allKnownItems: readonly string[],
): string[] {
  if (!pending || !Array.isArray(pending.options) || pending.options.length === 0) {
    return [];
  }
  const asksItem = pending.missingFields.some(
    (field) => field.trim().toLowerCase() === "item",
  );
  if (asksItem) {
    return pending.options.filter(
      (option) => !/^new\s+item\s*:/i.test(option.trim()),
    );
  }
  const knownKeys = new Set(allKnownItems.map((item) => item.toLowerCase()));
  return pending.options.filter((option) =>
    knownKeys.has(option.trim().toLowerCase()),
  );
}

export function buildInterpretationContext(
  pending: PendingClarification,
  hints?: InterpretItemHints,
  messageText?: string,
): InterpretContext;
export function buildInterpretationContext(
  pending: PendingClarification | null,
  hints?: InterpretItemHints,
  messageText?: string,
): InterpretContext | null;
export function buildInterpretationContext(
  pending: PendingClarification | null,
  hints?: InterpretItemHints,
  messageText?: string,
): InterpretContext | null {
  const recentItems = dedupeItemNames(hints?.recentItems, MAX_RECENT_ITEMS);
  const allKnownItems = dedupeItemNames(
    [...(hints?.knownItems ?? []), ...recentItems],
    MAX_KNOWN_ITEMS,
  );

  let knownItems: string[];
  let knownItemsTotal: number | undefined;

  if (messageText !== undefined) {
    const extraTexts = pending
      ? [pending.originalText, ...pending.priorAnswers]
      : undefined;
    const pinnedItems = pendingItemOptions(pending, allKnownItems);
    const pruned = selectRelevantKnownItems({
      knownItems: allKnownItems,
      messageText,
      extraTexts,
      pinnedItems,
      knownItemsTotal: hints?.knownItemsTotal,
    });
    knownItems = pruned.knownItems;
    knownItemsTotal = pruned.knownItemsTotal;
  } else {
    knownItems = allKnownItems;
    const explicitTotal =
      typeof hints?.knownItemsTotal === "number" &&
      Number.isFinite(hints.knownItemsTotal) &&
      hints.knownItemsTotal >= 0
        ? Math.trunc(hints.knownItemsTotal)
        : undefined;
    knownItemsTotal =
      explicitTotal !== undefined
        ? Math.max(explicitTotal, allKnownItems.length)
        : allKnownItems.length > 0
          ? allKnownItems.length
          : undefined;
  }

  const recentEvent = hints?.recentEvent ?? null;

  if (
    !pending &&
    knownItems.length === 0 &&
    recentItems.length === 0 &&
    knownItemsTotal === undefined &&
    !recentEvent
  ) {
    return null;
  }

  const context: InterpretContext = {};
  if (pending) {
    context.original_text = pending.originalText;
    context.previous_result = {
      type: "clarification",
      missing_fields: [...pending.missingFields],
      question: pending.question,
    };
  }
  if (knownItems.length > 0) {
    context.known_items = knownItems;
  }
  if (knownItemsTotal !== undefined) {
    context.known_items_total = knownItemsTotal;
  }
  if (recentItems.length > 0) {
    context.recent_items = recentItems;
  }
  if (recentEvent) {
    context.recent_event = { ...recentEvent };
  }
  return context;
}

export function prepareInterpretationRequest(
  pending: PendingClarification | null,
  userText: string,
  hints?: InterpretItemHints,
): PreparedInterpretation {
  const trimmed = userText.trim();
  if (
    pending &&
    !isBulkDeleteConfirmationClarification(pending) &&
    isCancelCommand(trimmed)
  ) {
    return {
      text: trimmed,
      continues: null,
      abandonedPending: true,
      cancelledPending: true,
      context: null,
    };
  }

  if (!pending || isUnrelatedToPending(trimmed, pending)) {
    return {
      text: trimmed,
      continues: null,
      abandonedPending: pending !== null,
      cancelledPending: false,
      context: buildInterpretationContext(null, hints, trimmed),
    };
  }

  return {
    text: buildInterpretationText(pending, trimmed),
    continues: pending,
    abandonedPending: false,
    cancelledPending: false,
    context: buildInterpretationContext(pending, hints, trimmed),
  };
}

function clarificationMadeProgress(
  previousMissing: readonly string[],
  nextMissing: readonly string[],
): boolean {
  const nextSet = new Set(
    nextMissing.map((field) => field.trim().toLowerCase()).filter(Boolean),
  );
  if (nextSet.size === 0 || nextSet.has("intent")) {
    return false;
  }
  return previousMissing.some((field) => {
    const normalized = field.trim().toLowerCase();
    return normalized.length > 0 && !nextSet.has(normalized);
  });
}

export function nextClarificationState(
  previous: PendingClarification | null,
  userText: string,
  result: Extract<InterpretationResult, { type: "clarification" }>,
): PendingClarification {
  const trimmed = userText.trim();
  const options = resolveClarificationOptions(result);

  if (!previous) {
    return {
      originalText: trimmed,
      question: result.question,
      missingFields: [...result.missing_fields],
      priorAnswers: [],
      acceptedAnswers: [],
      options,
    };
  }

  const madeProgress = clarificationMadeProgress(
    previous.missingFields,
    result.missing_fields,
  );

  if (madeProgress) {
    const baseAccepted = previous.acceptedAnswers ?? previous.priorAnswers;
    const nextAccepted = trimmed ? [...baseAccepted, trimmed] : [...baseAccepted];
    return {
      originalText: previous.originalText,
      question: result.question,
      missingFields: [...result.missing_fields],
      priorAnswers: [...nextAccepted],
      acceptedAnswers: nextAccepted,
      options,
    };
  }

  const accepted = previous.acceptedAnswers ?? [];
  const nextPrior = trimmed ? [...accepted, trimmed] : [...accepted];
  return {
    originalText: previous.originalText,
    question: result.question,
    missingFields: [...result.missing_fields],
    priorAnswers: nextPrior,
    acceptedAnswers: [...accepted],
    options,
  };
}

function normalizeForeignCurrencyFields(data: InterpretationEventData): void {
  const rawOriginalAmount = data.original_amount;
  if (
    typeof rawOriginalAmount === "number" &&
    Number.isFinite(rawOriginalAmount) &&
    rawOriginalAmount > 0
  ) {
    data.original_amount = rawOriginalAmount;
  } else {
    delete data.original_amount;
  }

  const rawOriginalCurrency = data.original_currency;
  if (typeof rawOriginalCurrency === "string" && rawOriginalCurrency.trim()) {
    data.original_currency = rawOriginalCurrency.trim().toUpperCase();
  } else {
    delete data.original_currency;
  }

  const rawExchangeRate = data.exchange_rate;
  if (
    typeof rawExchangeRate === "number" &&
    Number.isFinite(rawExchangeRate) &&
    rawExchangeRate > 0
  ) {
    data.exchange_rate = rawExchangeRate;
  } else {
    delete data.exchange_rate;
  }
}

/**
 * Copies the engine event. A null or blank date is removed so the backend
 * business-date default applies. Foreign-currency conversion metadata
 * (`original_amount`, `original_currency`, `exchange_rate`) is preserved when present.
 * Nothing is added from earlier turns.
 */
export function eventDataForConfirmation(
  engineData: InterpretationEventData,
): InterpretationEventData {
  const merged: InterpretationEventData = { ...engineData };
  if (typeof merged.date === "string" && merged.date.trim()) {
    merged.date = merged.date.trim();
  } else {
    delete merged.date;
  }
  normalizeForeignCurrencyFields(merged);
  return merged;
}

export function buildTextEventRequest(
  eventType: EventType,
  data: InterpretationEventData,
  locale: string,
  businessId: string,
): CreateEventRequest {
  const requestData: InterpretationEventData = { ...data };
  if (eventType !== "inventory_adjustment") {
    const currency = requestData.currency;
    const trimmedCurrency =
      typeof currency === "string" ? currency.trim() : "";
    requestData.currency =
      !trimmedCurrency || /^(?:birr|ብር)$/i.test(trimmedCurrency)
        ? "ETB"
        : trimmedCurrency.toUpperCase();
  }
  normalizeForeignCurrencyFields(requestData);

  return {
    business_id: businessId,
    language: locale,
    event_type: eventType,
    data: requestData,
  };
}

export function resolveAssistantTurn(args: {
  userText: string;
  continues: PendingClarification | null;
  interpretation: InterpretationResult;
}): AssistantTurnResolution {
  if (args.interpretation.type === "clarification") {
    if (isBusyReply(args.interpretation)) {
      return {
        action: "busy",
        text: args.interpretation.question,
        ...(args.interpretation.retry_after_seconds !== undefined
          ? { retryAfterSeconds: args.interpretation.retry_after_seconds }
          : {}),
      };
    }

    if (isInformationalReply(args.interpretation)) {
      return {
        action: "info",
        text: args.interpretation.question,
      };
    }

    const pending = nextClarificationState(
      args.continues,
      args.userText,
      args.interpretation,
    );
    return {
      action: "clarification",
      pending,
      question: args.interpretation.question,
      options: pending.options ?? resolveClarificationOptions(args.interpretation),
    };
  }

  if (args.interpretation.type === "create_event") {
    return {
      action: "await_confirmation",
      eventType: args.interpretation.event_type,
      data: eventDataForConfirmation(args.interpretation.data),
    };
  }

  if (args.interpretation.type === "update_event") {
    return {
      action: "await_update_confirmation",
      eventId: args.interpretation.event_id,
      eventType: args.interpretation.event_type,
      data: eventDataForConfirmation(args.interpretation.data),
      changes: args.interpretation.changes,
      ...(args.interpretation.message
        ? { message: args.interpretation.message }
        : {}),
    };
  }

  if (args.interpretation.type === "bulk_delete") {
    return {
      action: "bulk_delete",
      scope: args.interpretation.scope,
      eventTypes: args.interpretation.event_types ?? null,
      confirmed: Boolean(args.interpretation.confirmed),
    };
  }

  return {
    action: "query",
    query: args.interpretation.query,
  };
}

/**
 * Posts an event only after the user confirms the review modal.
 * Interpretation turns must not call this.
 */
export function confirmRecordedEvent<T>(
  request: CreateEventRequest,
  postEvent: (
    request: CreateEventRequest,
    initHeaders?: HeadersInit,
    options?: { idempotencyKey?: string },
  ) => Promise<T>,
  idempotencyKey?: string,
): Promise<T> {
  if (idempotencyKey) {
    return postEvent(request, undefined, { idempotencyKey });
  }
  return postEvent(request);
}
