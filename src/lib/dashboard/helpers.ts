import type { InventoryMetric, LowStockItem } from "@/lib/api/types";
import { formatAmount } from "@/lib/format";

export type InventoryDisplayState =
  | {
      kind: "items";
      items: LowStockItem[];
    }
  | {
      kind: "all_well_stocked";
      totalItems: number;
      title: string;
      subtitle: string;
    }
  | {
      kind: "empty";
      title: string;
      subtitle: string;
    };

/**
 * Resolves the inventory breakdown section display state.
 * Prefers `inventory.all_items` when present; when only low-stock `items` is
 * returned and it is empty while `total_items > 0`, shows a well-stocked state
 * instead of falsely claiming no inventory records exist.
 */
export function resolveInventoryDisplay(
  inventory: InventoryMetric | null | undefined,
): InventoryDisplayState {
  if (Array.isArray(inventory?.all_items) && inventory.all_items.length > 0) {
    return { kind: "items", items: inventory.all_items };
  }

  if (Array.isArray(inventory?.items) && inventory.items.length > 0) {
    return { kind: "items", items: inventory.items };
  }

  const totalItems = inventory?.total_items ?? 0;
  if (Number.isFinite(totalItems) && totalItems > 0) {
    return {
      kind: "all_well_stocked",
      totalItems,
      title: "All items are well stocked",
      subtitle:
        totalItems === 1
          ? "Your 1 tracked inventory item is above the low-stock threshold."
          : `All ${totalItems} tracked inventory items are above the low-stock threshold.`,
    };
  }

  return {
    kind: "empty",
    title: "No inventory records found",
    subtitle:
      "Purchases, sales, and stock adjustments recorded in Assistant will automatically update your on-hand quantities here.",
  };
}

/**
 * Formats a compact secondary-currency note (e.g. "Also 50 USD") for a metric
 * card when `currency_breakdown` contains additional non-primary currencies.
 * Returns null safely when absent or when only the primary currency is present.
 */
export function formatSecondaryCurrenciesNote(
  breakdown: Record<string, number> | null | undefined,
  primaryCurrency?: string | null,
): string | null {
  if (!breakdown || typeof breakdown !== "object") {
    return null;
  }

  const primary = (primaryCurrency ?? "ETB").trim().toUpperCase();
  const secondary: string[] = [];

  for (const [rawCode, rawAmount] of Object.entries(breakdown)) {
    const code = rawCode.trim().toUpperCase();
    if (!code || code === primary) continue;
    if (typeof rawAmount !== "number" || !Number.isFinite(rawAmount) || rawAmount === 0) {
      continue;
    }
    secondary.push(formatAmount(rawAmount, code));
  }

  if (secondary.length === 0) {
    return null;
  }

  return `Also ${secondary.join(", ")}`;
}
