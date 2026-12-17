export const MAX_PRUNED_KNOWN_ITEMS = 20;

const MIN_PREFIX_LENGTH = 3;
const MIN_FUZZY_LENGTH = 4;

/**
 * Common English filler and bookkeeping words that should not trigger
 * fuzzy/prefix false positives (e.g. "sold" -> "Gold", "each" -> "Peach",
 * "birr" -> "Bird"). Exact token matches still apply.
 */
const FUZZY_STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "but",
  "of",
  "to",
  "in",
  "on",
  "at",
  "by",
  "for",
  "from",
  "with",
  "about",
  "into",
  "is",
  "am",
  "are",
  "was",
  "were",
  "be",
  "been",
  "do",
  "did",
  "does",
  "have",
  "has",
  "had",
  "i",
  "me",
  "my",
  "we",
  "our",
  "you",
  "your",
  "they",
  "them",
  "it",
  "its",
  "this",
  "that",
  "these",
  "those",
  "here",
  "there",
  "what",
  "which",
  "who",
  "when",
  "where",
  "how",
  "many",
  "much",
  "some",
  "any",
  "all",
  "just",
  "also",
  "very",
  "more",
  "most",
  "today",
  "yesterday",
  "tomorrow",
  "week",
  "month",
  "year",
  "sold",
  "sell",
  "bought",
  "buy",
  "spent",
  "spend",
  "paid",
  "pay",
  "owed",
  "owes",
  "owe",
  "birr",
  "etb",
  "usd",
  "each",
  "total",
  "pair",
  "pairs",
  "piece",
  "pieces",
  "left",
  "stock",
  "please",
  "okay",
  "thanks",
  "thank",
  "hello",
]);

function normalizeWhitespace(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export function tokenizeItemText(text: string): string[] {
  const lowered = text.toLowerCase();
  const matches = lowered.match(/[\p{L}\p{N}]+/gu);
  return matches ? matches.filter((token) => token.length > 0) : [];
}

/**
 * Returns normalized singular/base forms for a token so singular/plural
 * variants (e.g. "shoes"/"shoe", "berries"/"berry", "boxes"/"box",
 * "scarves"/"scarf") match without affecting non-Latin scripts.
 */
export function singularizeVariants(token: string): string[] {
  const variants = new Set<string>([token]);
  if (!/^[a-z]+$/.test(token) || token.length < 3) {
    return [token];
  }

  if (token.length >= 4 && token.endsWith("ies")) {
    variants.add(`${token.slice(0, -3)}y`);
  }
  if (token.length >= 5 && token.endsWith("ves")) {
    variants.add(`${token.slice(0, -3)}f`);
    variants.add(`${token.slice(0, -3)}fe`);
  }
  if (
    token.length >= 4 &&
    /(?:ches|shes|xes|zes|sses)$/.test(token)
  ) {
    variants.add(token.slice(0, -2));
  }
  if (token.length >= 5 && token.endsWith("oes")) {
    variants.add(token.slice(0, -2));
    variants.add(token.slice(0, -1));
  }
  if (token.length >= 3 && token.endsWith("s") && !token.endsWith("ss")) {
    variants.add(token.slice(0, -1));
  }

  return Array.from(variants);
}

/**
 * Optimal string alignment (Damerau-Levenshtein) check for edit distance <= 1:
 * handles 1 substitution, 1 insertion, 1 deletion, or 1 adjacent swap.
 */
export function isWithinEditDistanceOne(a: string, b: string): boolean {
  if (a === b) return true;
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > 1) return false;

  if (lenA === lenB) {
    let diff = 0;
    let firstDiff = -1;
    let secondDiff = -1;
    for (let i = 0; i < lenA; i += 1) {
      if (a[i] !== b[i]) {
        diff += 1;
        if (diff === 1) {
          firstDiff = i;
        } else if (diff === 2) {
          secondDiff = i;
        } else {
          return false;
        }
      }
    }
    if (diff === 1) return true;
    // Adjacent transposition (e.g. "shose" <-> "shoes", "shrit" <-> "shirt")
    return (
      diff === 2 &&
      secondDiff === firstDiff + 1 &&
      a[firstDiff] === b[secondDiff] &&
      a[secondDiff] === b[firstDiff]
    );
  }

  const shorter = lenA < lenB ? a : b;
  const longer = lenA < lenB ? b : a;
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i += 1;
      j += 1;
    } else {
      if (skipped) return false;
      skipped = true;
      j += 1;
    }
  }
  return true;
}

/**
 * Returns a match strength between an item token and a message token:
 * - 3: exact or singular/plural match
 * - 2: prefix match of 3+ chars
 * - 1: edit distance <= 1 for words of 4+ chars
 * - 0: no match
 */
function tokenMatchScore(itemToken: string, messageToken: string): number {
  const itemVariants = singularizeVariants(itemToken);
  const messageVariants = singularizeVariants(messageToken);

  for (const iv of itemVariants) {
    for (const mv of messageVariants) {
      if (iv === mv) {
        return 3;
      }
    }
  }

  if (FUZZY_STOP_WORDS.has(itemToken) || FUZZY_STOP_WORDS.has(messageToken)) {
    return 0;
  }

  for (const iv of itemVariants) {
    for (const mv of messageVariants) {
      if (iv.length >= MIN_PREFIX_LENGTH && mv.length >= MIN_PREFIX_LENGTH) {
        if (iv.startsWith(mv) || mv.startsWith(iv)) {
          return 2;
        }
      }
    }
  }

  for (const iv of itemVariants) {
    for (const mv of messageVariants) {
      if (iv.length >= MIN_FUZZY_LENGTH && mv.length >= MIN_FUZZY_LENGTH) {
        if (isWithinEditDistanceOne(iv, mv)) {
          return 1;
        }
      }
    }
  }

  return 0;
}

function itemMatchScore(
  itemName: string,
  normalizedMessage: string,
  messageTokens: readonly string[],
): number {
  const itemTokens = tokenizeItemText(itemName);
  if (itemTokens.length === 0 || messageTokens.length === 0) {
    return 0;
  }

  const normalizedItem = normalizeWhitespace(itemName);
  if (normalizedItem && normalizedMessage === normalizedItem) {
    return 5;
  }

  // Multi-word phrase match (singular/plural-insensitive contiguous token match)
  if (itemTokens.length > 1 && messageTokens.length >= itemTokens.length) {
    for (let start = 0; start <= messageTokens.length - itemTokens.length; start += 1) {
      let allExact = true;
      for (let offset = 0; offset < itemTokens.length; offset += 1) {
        if (tokenMatchScore(itemTokens[offset], messageTokens[start + offset]) < 3) {
          allExact = false;
          break;
        }
      }
      if (allExact) {
        return 4;
      }
    }
  }

  let bestScore = 0;
  let significantItemTokens = 0;
  let exactMatchedItemTokens = 0;
  for (const itemToken of itemTokens) {
    // Avoid single-character tokens in multi-word names matching noise (e.g. "a")
    if (itemTokens.length > 1 && itemToken.length < 2) {
      continue;
    }
    if (itemTokens.length > 1 && FUZZY_STOP_WORDS.has(itemToken)) {
      continue;
    }
    significantItemTokens += 1;
    let tokenBest = 0;
    for (const messageToken of messageTokens) {
      if (messageToken.length < 2 && itemTokens.length > 1) {
        continue;
      }
      const score = tokenMatchScore(itemToken, messageToken);
      if (score > tokenBest) {
        tokenBest = score;
      }
    }
    if (tokenBest >= 3) {
      exactMatchedItemTokens += 1;
    }
    if (tokenBest > bestScore) {
      bestScore = tokenBest;
    }
  }

  // Full coverage exact match (e.g. "Shoes" in "I sold 2 shoes") outranks partial multi-word matches ("Shoe Style 1").
  if (
    significantItemTokens > 0 &&
    exactMatchedItemTokens === significantItemTokens &&
    bestScore >= 3
  ) {
    return 4;
  }

  return bestScore;
}

export function doesItemMatchText(itemName: string, text: string): boolean {
  const normalized = normalizeWhitespace(text);
  if (!normalized) return false;
  const tokens = tokenizeItemText(normalized);
  return itemMatchScore(itemName, normalized, tokens) > 0;
}

function dedupePreserveOrder(items: readonly string[] | null | undefined): string[] {
  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of items) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(trimmed);
  }
  return cleaned;
}

export interface SelectRelevantKnownItemsArgs {
  knownItems: readonly string[] | null | undefined;
  messageText: string;
  /** Additional reference texts (e.g. pending original statement or prior answers). */
  extraTexts?: readonly string[];
  /** Item candidates that must stay in context (e.g. pending which-item options). */
  pinnedItems?: readonly string[];
  /** Known total distinct item count if larger than `knownItems.length`. */
  knownItemsTotal?: number;
  maxItems?: number;
}

export interface RelevantKnownItemsResult {
  knownItems: string[];
  knownItemsTotal: number | undefined;
}

/**
 * Selects only the shop items relevant to the current message (and any
 * continuation context), capped at `maxItems` (default 20).
 *
 * - Keeps the single-item shop fallback: if the shop has exactly 1 distinct
 *   item, it is always included even when it does not match the text.
 * - Reports `knownItemsTotal` whenever the shop item list is known (either
 *   non-empty `knownItems` or an explicit non-negative `knownItemsTotal`).
 */
export function selectRelevantKnownItems(
  args: SelectRelevantKnownItemsArgs,
): RelevantKnownItemsResult {
  const maxItems =
    typeof args.maxItems === "number" && Number.isFinite(args.maxItems) && args.maxItems > 0
      ? Math.trunc(args.maxItems)
      : MAX_PRUNED_KNOWN_ITEMS;

  const dedupedKnown = dedupePreserveOrder(args.knownItems);
  const pinned = dedupePreserveOrder(args.pinnedItems);

  const explicitTotal =
    typeof args.knownItemsTotal === "number" &&
    Number.isFinite(args.knownItemsTotal) &&
    args.knownItemsTotal >= 0
      ? Math.trunc(args.knownItemsTotal)
      : undefined;

  const knownItemsTotal =
    explicitTotal !== undefined
      ? Math.max(explicitTotal, dedupedKnown.length)
      : dedupedKnown.length > 0
        ? dedupedKnown.length
        : undefined;

  // Single-item shop fallback: always include the sole item even without a text match.
  if (
    dedupedKnown.length === 1 &&
    (knownItemsTotal === undefined || knownItemsTotal === 1)
  ) {
    const merged = dedupePreserveOrder([dedupedKnown[0], ...pinned]).slice(
      0,
      maxItems,
    );
    return {
      knownItems: merged,
      knownItemsTotal: 1,
    };
  }

  const candidateTexts = [args.messageText, ...(args.extraTexts ?? [])]
    .map((text) => normalizeWhitespace(text))
    .filter((text) => text.length > 0);
  const tokenizedTexts = candidateTexts.map((text) => ({
    normalized: text,
    tokens: tokenizeItemText(text),
  }));

  const pinnedKeys = new Set(pinned.map((item) => item.toLowerCase()));
  const scored: Array<{ item: string; score: number; index: number }> = [];
  const seenKeys = new Set<string>();

  for (let index = 0; index < dedupedKnown.length; index += 1) {
    const item = dedupedKnown[index];
    const key = item.toLowerCase();
    seenKeys.add(key);

    if (pinnedKeys.has(key)) {
      scored.push({ item, score: 6, index });
      continue;
    }

    let bestScore = 0;
    for (const entry of tokenizedTexts) {
      const score = itemMatchScore(item, entry.normalized, entry.tokens);
      if (score > bestScore) {
        bestScore = score;
      }
    }

    if (bestScore > 0) {
      scored.push({ item, score: bestScore, index });
    }
  }

  // Include pinned items that were not already in dedupedKnown (e.g. server-proposed options).
  let extraIndex = dedupedKnown.length;
  for (const item of pinned) {
    const key = item.toLowerCase();
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    scored.push({ item, score: 6, index: extraIndex });
    extraIndex += 1;
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.index - b.index;
  });

  const selected = scored.slice(0, maxItems).map((entry) => entry.item);

  return {
    knownItems: selected,
    knownItemsTotal,
  };
}
