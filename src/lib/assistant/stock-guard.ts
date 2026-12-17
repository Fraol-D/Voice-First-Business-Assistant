import type {
  DashboardResponse,
  EventType,
  InsufficientStockDetails,
  LowStockItem,
} from "@/lib/api/types";
import { singularizeVariants, tokenizeItemText } from "@/lib/assistant/item-context";
import type { InterpolationValues } from "@/lib/i18n/types";

export type StockWarning = InsufficientStockDetails;

type TranslateFn = (key: string, values?: InterpolationValues) => string;

export function normalizeStockItemName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

function normalizedSingularKey(name: string): string {
  const tokens = tokenizeItemText(normalizeStockItemName(name));
  if (tokens.length === 0) return "";
  return tokens
    .map((token) => {
      const variants = singularizeVariants(token);
      return variants[variants.length - 1] ?? token;
    })
    .join(" ");
}

/**
 * Extracts known inventory stock quantities from a dashboard response.
 * Prefers `inventory.all_items` and merges any remaining entries from `inventory.items`.
 */
export function extractInventoryStockList(
  dashboard: DashboardResponse | null | undefined,
): LowStockItem[] {
  const inventory = dashboard?.inventory;
  if (!inventory) return [];

  const primary = Array.isArray(inventory.all_items) ? inventory.all_items : [];
  const secondary = Array.isArray(inventory.items) ? inventory.items : [];
  const seen = new Set<string>();
  const result: LowStockItem[] = [];

  for (const entry of [...primary, ...secondary]) {
    if (!entry || typeof entry.item !== "string") continue;
    const trimmed = entry.item.trim();
    if (!trimmed) continue;
    if (typeof entry.quantity !== "number" || !Number.isFinite(entry.quantity)) {
      continue;
    }
    const key = normalizeStockItemName(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      item: trimmed,
      quantity: entry.quantity,
      unit: typeof entry.unit === "string" ? entry.unit.trim() : "",
    });
  }

  return result;
}

/**
 * Matches a sale item name against known inventory items using exact
 * normalized matching first, then singular/plural normalized matching.
 */
export function findKnownStockItem(
  itemName: string,
  knownStock: readonly LowStockItem[],
): LowStockItem | null {
  const target = normalizeStockItemName(itemName);
  if (!target || knownStock.length === 0) return null;

  for (const entry of knownStock) {
    if (normalizeStockItemName(entry.item) === target) {
      return entry;
    }
  }

  const targetSingular = normalizedSingularKey(target);
  if (!targetSingular) return null;

  const singularMatches = knownStock.filter(
    (entry) => normalizedSingularKey(entry.item) === targetSingular,
  );
  return singularMatches.length === 1 ? singularMatches[0] : null;
}

/**
 * Checks if a sale's requested quantity exceeds the stock the app already
 * knows from dashboard inventory. Returns null for non-sales or untracked items.
 */
export function checkSaleOversellWarning(args: {
  eventType: EventType;
  data: Record<string, unknown>;
  knownStock: readonly LowStockItem[];
  /**
   * When editing an existing sale of the same item, pass its previously saved
   * quantity so available stock excludes the edited sale (matching backend PATCH).
   */
  previousQuantityForSameItem?: number;
}): StockWarning | null {
  if (args.eventType !== "sale") {
    return null;
  }

  const rawItem = args.data.item;
  const itemName = typeof rawItem === "string" ? rawItem.trim() : "";
  if (!itemName) {
    return null;
  }

  const rawQuantity = args.data.quantity;
  const requested =
    typeof rawQuantity === "number" && Number.isFinite(rawQuantity)
      ? rawQuantity
      : typeof rawQuantity === "string" &&
          rawQuantity.trim() &&
          Number.isFinite(Number(rawQuantity.trim()))
        ? Number(rawQuantity.trim())
        : null;

  if (requested === null || requested <= 0) {
    return null;
  }

  const matched = findKnownStockItem(itemName, args.knownStock);
  if (!matched) {
    return null;
  }

  const priorQty =
    typeof args.previousQuantityForSameItem === "number" &&
    Number.isFinite(args.previousQuantityForSameItem) &&
    args.previousQuantityForSameItem > 0
      ? args.previousQuantityForSameItem
      : 0;

  const available = matched.quantity + priorQty;
  if (requested <= available) {
    return null;
  }

  return {
    item: matched.item,
    available,
    requested,
    unit: matched.unit.trim() || null,
  };
}

/**
 * Formats the localized insufficient stock message:
 * "Only {available} {item} in stock, but this sale is for {requested}."
 */
export function formatInsufficientStockMessage(
  details: InsufficientStockDetails,
  t: TranslateFn,
): string {
  return t("stockGuard.insufficientMessage", {
    available: details.available.toLocaleString("en-US"),
    item: details.item,
    requested: details.requested.toLocaleString("en-US"),
  });
}

/**
 * Applies an optimistic local stock delta after a confirmed event or undo.
 * Untracked items become tracked on purchases or inventory adjustments,
 * while untracked sales leave the list unchanged.
 */
export function applyLocalStockDelta(
  knownStock: readonly LowStockItem[],
  eventType: EventType,
  data: Record<string, unknown>,
  direction: 1 | -1 = 1,
): LowStockItem[] {
  if (
    eventType !== "sale" &&
    eventType !== "sale_return" &&
    eventType !== "purchase" &&
    eventType !== "inventory_adjustment"
  ) {
    return [...knownStock];
  }

  const itemName = typeof data.item === "string" ? data.item.trim() : "";
  const qty =
    typeof data.quantity === "number" && Number.isFinite(data.quantity)
      ? data.quantity
      : null;

  if (!itemName || qty === null) {
    return [...knownStock];
  }

  const delta = (eventType === "sale" ? -qty : qty) * direction;
  const matched = findKnownStockItem(itemName, knownStock);

  if (matched) {
    const matchedKey = normalizeStockItemName(matched.item);
    return knownStock.map((entry) =>
      normalizeStockItemName(entry.item) === matchedKey
        ? { ...entry, quantity: entry.quantity + delta }
        : entry,
    );
  }

  if (
    direction === 1 &&
    (eventType === "purchase" || eventType === "inventory_adjustment")
  ) {
    const unit = typeof data.unit === "string" ? data.unit.trim() : "";
    return [...knownStock, { item: itemName, quantity: delta, unit }];
  }

  return [...knownStock];
}
