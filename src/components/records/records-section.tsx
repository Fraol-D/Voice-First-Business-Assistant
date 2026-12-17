"use client";

import React, { useEffect, useMemo, useState } from "react";
import { listEvents } from "@/lib/api/client";
import type { EventRecord, LowStockItem } from "@/lib/api/types";
import { formatAmount } from "@/lib/format";
import {
  buildFiltersFromUiState,
  clampOffsetAfterDelete,
  computePagination,
  DEFAULT_PAGE_SIZE,
  validateDateRange,
  type RecordsTypeFilter,
} from "@/lib/records/query";
import {
  extractRecordAmount,
  extractRecordDate,
  extractRecordSecondaryDetail,
  formatRecordPrimaryLabel,
  formatRecordQuantity,
  isEventType,
} from "@/lib/records/edit-form";
import { formatSalePaidOwedCompact } from "@/lib/records/credit";
import { useTranslation } from "@/lib/i18n";
import { RecordEditModal } from "./record-edit-modal";
import { RecordDeleteDialog } from "./record-delete-dialog";

const FILTER_OPTIONS: readonly RecordsTypeFilter[] = [
  "all",
  "sale",
  "sale_return",
  "purchase",
  "expense",
  "customer_debt",
  "debt_payment",
  "inventory_adjustment",
];

const DEMO_RECORDS: EventRecord[] = [
  {
    id: "demo_evt_1",
    event_type: "sale",
    language: "en",
    data: {
      item: "cotton shirts",
      quantity: 2,
      unit: "pcs",
      amount: 900,
      currency: "ETB",
      customer: "Abebe Bikila",
      date: "2026-10-08",
    },
    created_at: "2026-10-08T14:30:00Z",
    updated_at: null,
  },
  {
    id: "demo_evt_2",
    event_type: "expense",
    language: "en",
    data: {
      description: "Store electricity utility payment",
      category: "utilities",
      amount: 450,
      currency: "ETB",
      date: "2026-10-08",
    },
    created_at: "2026-10-08T12:15:00Z",
    updated_at: null,
  },
  {
    id: "demo_evt_3",
    event_type: "customer_debt",
    language: "en",
    data: {
      customer: "Tigist Assefa",
      amount: 500,
      currency: "ETB",
      direction: "owed_to_business",
      date: "2026-10-08",
    },
    created_at: "2026-10-08T09:00:00Z",
    updated_at: null,
  },
  {
    id: "demo_evt_4",
    event_type: "purchase",
    language: "en",
    data: {
      item: "leather shoes",
      quantity: 10,
      unit: "pairs",
      amount: 15000,
      currency: "ETB",
      supplier: "Merkato Wholesale",
      date: "2026-10-07",
    },
    created_at: "2026-10-07T16:20:00Z",
    updated_at: null,
  },
  {
    id: "demo_evt_5",
    event_type: "inventory_adjustment",
    language: "en",
    data: {
      item: "cotton shirts",
      quantity: -1,
      unit: "pcs",
      reason: "damaged",
      date: "2026-10-07",
    },
    created_at: "2026-10-07T11:00:00Z",
    updated_at: null,
  },
];

function getTypeBadgeClass(type: string): string {
  switch (type.toLowerCase()) {
    case "sale":
      return "bg-success/15 text-success border-success/20";
    case "sale_return":
      return "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/20";
    case "expense":
      return "bg-error/15 text-error border-error/20";
    case "purchase":
      return "bg-accent/15 text-accent border-accent/20";
    case "customer_debt":
      return "bg-warning/15 text-warning border-warning/20";
    case "debt_payment":
      return "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/20";
    case "inventory_adjustment":
      return "bg-foreground/10 text-foreground border-border";
    default:
      return "bg-surface-strong text-muted border-border";
  }
}

export interface RecordsSectionProps {
  enabled: boolean;
  previewMode?: boolean;
  refreshToken?: number;
  knownStock?: readonly LowStockItem[];
  onRecordsMutated?: () => void | Promise<void>;
}

export function RecordsSection({
  enabled,
  previewMode = false,
  refreshToken = 0,
  knownStock = [],
  onRecordsMutated,
}: RecordsSectionProps) {
  const { t } = useTranslation();

  const [typeFilter, setTypeFilter] = useState<RecordsTypeFilter>("all");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [offset, setOffset] = useState(0);

  const [fetchState, setFetchState] = useState<{
    key: string;
    items: EventRecord[];
    total: number;
    limit: number;
    error: string | null;
  } | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [editingRecord, setEditingRecord] = useState<EventRecord | null>(null);
  const [deletingRecord, setDeletingRecord] = useState<EventRecord | null>(null);
  const [demoRecords, setDemoRecords] = useState<EventRecord[]>(DEMO_RECORDS);
  const [reloadTick, setReloadTick] = useState(0);

  const dateRangeError = useMemo(
    () => validateDateRange(startDate, endDate),
    [startDate, endDate],
  );

  const hasActiveFilters =
    typeFilter !== "all" || Boolean(startDate.trim()) || Boolean(endDate.trim());

  const fetchKey = `${typeFilter}|${startDate}|${endDate}|${offset}|${refreshToken}|${reloadTick}`;

  useEffect(() => {
    if (previewMode || !enabled || dateRangeError) {
      return;
    }

    const controller = new AbortController();
    const filters = buildFiltersFromUiState({
      typeFilter,
      start: startDate,
      end: endDate,
      limit: DEFAULT_PAGE_SIZE,
      offset,
    });

    void listEvents(filters, undefined, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.ok) {
          setFetchState({
            key: fetchKey,
            items: result.data.items,
            total: result.data.total,
            limit: result.data.limit,
            error: null,
          });
        } else {
          setFetchState((prev) => ({
            key: fetchKey,
            items: prev?.items ?? [],
            total: prev?.total ?? 0,
            limit: prev?.limit ?? DEFAULT_PAGE_SIZE,
            error: result.message || t("records.error.loadFailed"),
          }));
        }
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setFetchState((prev) => ({
          key: fetchKey,
          items: prev?.items ?? [],
          total: prev?.total ?? 0,
          limit: prev?.limit ?? DEFAULT_PAGE_SIZE,
          error: t("records.error.loadFailed"),
        }));
      });

    return () => {
      controller.abort();
    };
  }, [
    previewMode,
    enabled,
    dateRangeError,
    typeFilter,
    startDate,
    endDate,
    offset,
    fetchKey,
    t,
  ]);

  const loading = Boolean(
    enabled && !previewMode && !dateRangeError && fetchState?.key !== fetchKey,
  );
  const items = useMemo(() => fetchState?.items ?? [], [fetchState]);
  const total = fetchState?.total ?? 0;
  const limit = fetchState?.limit ?? DEFAULT_PAGE_SIZE;
  const error = fetchState?.key === fetchKey ? fetchState.error : null;

  const previewSlice = useMemo(() => {
    if (!previewMode) {
      return { visible: items, totalCount: total, pageLimit: limit };
    }
    const filtered = demoRecords.filter((rec) => {
      if (typeFilter !== "all" && rec.event_type !== typeFilter) {
        return false;
      }
      const recDate = extractRecordDate(rec);
      if (startDate && recDate && recDate < startDate) {
        return false;
      }
      if (endDate && recDate && recDate > endDate) {
        return false;
      }
      return true;
    });
    return {
      visible: filtered.slice(offset, offset + DEFAULT_PAGE_SIZE),
      totalCount: filtered.length,
      pageLimit: DEFAULT_PAGE_SIZE,
    };
  }, [previewMode, items, total, limit, demoRecords, typeFilter, startDate, endDate, offset]);

  const displayedItems = previewSlice.visible;
  const displayedTotal = previewSlice.totalCount;
  const displayedLimit = previewSlice.pageLimit;

  const pagination = useMemo(
    () =>
      computePagination({
        total: displayedTotal,
        limit: displayedLimit,
        offset,
        itemCount: displayedItems.length,
      }),
    [displayedTotal, displayedLimit, offset, displayedItems.length],
  );

  const handleTypeChange = (nextType: RecordsTypeFilter) => {
    setTypeFilter(nextType);
    setOffset(0);
    setFeedback(null);
  };

  const handleStartDateChange = (nextStart: string) => {
    setStartDate(nextStart);
    setOffset(0);
    setFeedback(null);
  };

  const handleEndDateChange = (nextEnd: string) => {
    setEndDate(nextEnd);
    setOffset(0);
    setFeedback(null);
  };

  const handleClearFilters = () => {
    setTypeFilter("all");
    setStartDate("");
    setEndDate("");
    setOffset(0);
    setFeedback(null);
  };

  const handleRecordSaved = (updated: EventRecord, message?: string) => {
    setEditingRecord(null);
    setFeedback(message || t("records.feedback.updated"));
    if (previewMode) {
      setDemoRecords((prev) =>
        prev.map((rec) => (rec.id === updated.id ? updated : rec)),
      );
      return;
    }
    setReloadTick((n) => n + 1);
    void onRecordsMutated?.();
  };

  const handleRecordDeleted = (eventId: string, message?: string) => {
    setDeletingRecord(null);
    setFeedback(message || t("records.feedback.deleted"));
    if (previewMode) {
      const remaining = demoRecords.filter((rec) => rec.id !== eventId);
      setDemoRecords(remaining);
      const nextOffset = clampOffsetAfterDelete({
        totalAfterDelete: remaining.length,
        limit: DEFAULT_PAGE_SIZE,
        currentOffset: offset,
      });
      if (nextOffset !== offset) {
        setOffset(nextOffset);
      }
      return;
    }

    const nextOffset = clampOffsetAfterDelete({
      totalAfterDelete: Math.max(0, total - 1),
      limit: displayedLimit,
      currentOffset: offset,
    });
    if (nextOffset !== offset) {
      setOffset(nextOffset);
    } else {
      setReloadTick((n) => n + 1);
    }
    void onRecordsMutated?.();
  };

  const renderSecondaryText = (record: EventRecord): string | null => {
    const detail = extractRecordSecondaryDetail(record);
    if (!detail) return null;
    if (detail.kind === "direction") {
      if (detail.value === "owed_to_business") {
        return t("cards.debtDirectionOwedToBusiness");
      }
      if (detail.value === "owed_by_business") {
        return t("cards.debtDirectionOwedByBusiness");
      }
      return detail.value;
    }
    return t(`records.details.${detail.kind}`, { value: detail.value });
  };

  return (
    <section
      id="records"
      aria-labelledby="records-section-title"
      className="rounded-2xl border border-border bg-surface/50 p-5 sm:p-6 space-y-5"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h2
            id="records-section-title"
            className="font-display font-semibold text-lg text-foreground"
          >
            {t("records.title")}
          </h2>
          <p className="text-xs text-muted mt-0.5">{t("records.subtitle")}</p>
        </div>

        <div className="flex items-center gap-2">
          <span className="rounded-full bg-surface-strong px-2.5 py-1 text-[11px] font-medium text-muted">
            {pagination.total > 0
              ? t("records.pagination.summary", {
                  start: pagination.start,
                  end: pagination.end,
                  total: pagination.total,
                })
              : t("records.pagination.empty")}
          </span>
        </div>
      </div>

      {/* Filters */}
      <div className="space-y-3">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label={t("records.filters.type")}
        >
          {FILTER_OPTIONS.map((option) => {
            const active = typeFilter === option;
            return (
              <button
                key={option}
                type="button"
                onClick={() => handleTypeChange(option)}
                aria-pressed={active}
                className={`inline-flex min-h-[36px] items-center justify-center rounded-full border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? "border-accent bg-accent text-white shadow-sm"
                    : "border-border bg-background/60 text-muted hover:border-border-strong hover:text-foreground"
                }`}
              >
                {t(`records.filters.${option}`)}
              </button>
            );
          })}
        </div>

        <div className="flex flex-col sm:flex-row sm:items-end gap-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 flex-1 max-w-md">
            <div>
              <label
                htmlFor="records-filter-start"
                className="block text-[11px] font-medium text-muted mb-1"
              >
                {t("records.filters.startDate")}
              </label>
              <input
                id="records-filter-start"
                type="date"
                value={startDate}
                onChange={(e) => handleStartDateChange(e.target.value)}
                className="w-full min-h-[40px] rounded-xl border border-border bg-background/70 px-3 py-1.5 text-xs sm:text-sm text-foreground outline-none focus:border-accent transition-colors"
              />
            </div>

            <div>
              <label
                htmlFor="records-filter-end"
                className="block text-[11px] font-medium text-muted mb-1"
              >
                {t("records.filters.endDate")}
              </label>
              <input
                id="records-filter-end"
                type="date"
                value={endDate}
                onChange={(e) => handleEndDateChange(e.target.value)}
                className="w-full min-h-[40px] rounded-xl border border-border bg-background/70 px-3 py-1.5 text-xs sm:text-sm text-foreground outline-none focus:border-accent transition-colors"
              />
            </div>
          </div>

          {hasActiveFilters ? (
            <button
              type="button"
              onClick={handleClearFilters}
              className="inline-flex min-h-[40px] items-center justify-center self-start sm:self-end rounded-full border border-border bg-background/60 px-3.5 py-1.5 text-xs font-medium text-muted hover:border-border-strong hover:text-foreground transition-colors cursor-pointer"
            >
              {t("records.filters.clear")}
            </button>
          ) : null}
        </div>

        {dateRangeError ? (
          <p
            className="rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-2 text-xs text-foreground"
            role="alert"
          >
            {t(`records.validation.${dateRangeError}`)}
          </p>
        ) : null}
      </div>

      {/* Inline feedback banner */}
      {feedback ? (
        <div
          className="flex items-center justify-between gap-2 rounded-xl border border-success/30 bg-success/10 px-3.5 py-2.5 text-xs text-foreground"
          role="status"
          aria-live="polite"
        >
          <span>{feedback}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-muted hover:text-foreground cursor-pointer font-medium"
            aria-label={t("common.close")}
          >
            &times;
          </button>
        </div>
      ) : null}

      {/* Error State */}
      {error && !previewMode ? (
        <div
          className="rounded-xl border border-error/30 bg-error/10 p-4 text-xs sm:text-sm text-error flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          role="alert"
        >
          <span className="font-medium">{error}</span>
          <button
            type="button"
            onClick={() => setReloadTick((n) => n + 1)}
            disabled={loading}
            className="inline-flex min-h-[36px] items-center justify-center self-start sm:self-auto rounded-full border border-error/30 bg-surface px-3.5 py-1 text-xs font-semibold text-foreground hover:border-border-strong transition-colors cursor-pointer disabled:opacity-50"
          >
            {t("records.actions.retry")}
          </button>
        </div>
      ) : null}

      {/* Records List: Loading / Data / Empty */}
      {loading && !previewMode ? (
        <div className="space-y-2.5" aria-busy="true">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="h-16 rounded-xl border border-border bg-surface animate-pulse"
            />
          ))}
        </div>
      ) : displayedItems.length > 0 ? (
        <>
          {/* Desktop Table */}
          <div className="hidden md:block overflow-x-auto rounded-xl border border-border bg-background/40">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-border text-[11px] font-semibold uppercase tracking-wider text-muted">
                  <th className="py-3 px-4">{t("records.columns.type")}</th>
                  <th className="py-3 px-4">{t("records.columns.details")}</th>
                  <th className="py-3 px-4 text-right">
                    {t("records.columns.quantity")}
                  </th>
                  <th className="py-3 px-4 text-right">
                    {t("records.columns.amount")}
                  </th>
                  <th className="py-3 px-4">{t("records.columns.date")}</th>
                  <th className="py-3 px-4 text-right">
                    {t("records.columns.actions")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70 text-sm">
                {displayedItems.map((record) => {
                  const badgeLabel = isEventType(record.event_type)
                    ? t(`records.badges.${record.event_type}`)
                    : record.event_type;
                  const primaryLabel = formatRecordPrimaryLabel(record);
                  const secondaryLabel = renderSecondaryText(record);
                  const quantityLabel = formatRecordQuantity(record);
                  const amountInfo = extractRecordAmount(record);
                  const paidOwedLabel =
                    record.event_type === "sale"
                      ? formatSalePaidOwedCompact(record.data, t)
                      : null;
                  const dateLabel = extractRecordDate(record);

                  return (
                    <tr
                      key={record.id}
                      className="hover:bg-surface/60 transition-colors"
                    >
                      <td className="py-3 px-4 align-middle whitespace-nowrap">
                        <span
                          className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${getTypeBadgeClass(record.event_type)}`}
                        >
                          {badgeLabel}
                        </span>
                      </td>
                      <td className="py-3 px-4 align-middle max-w-[260px]">
                        <div className="font-medium text-foreground truncate">
                          {primaryLabel}
                        </div>
                        {secondaryLabel ? (
                          <div className="text-[11px] text-muted truncate">
                            {secondaryLabel}
                          </div>
                        ) : null}
                      </td>
                      <td className="py-3 px-4 align-middle text-right whitespace-nowrap text-xs text-muted">
                        {quantityLabel ?? "—"}
                      </td>
                      <td className="py-3 px-4 align-middle text-right whitespace-nowrap font-display font-semibold text-xs sm:text-sm text-foreground">
                        <div>
                          {amountInfo
                            ? formatAmount(amountInfo.amount, amountInfo.currency)
                            : "—"}
                        </div>
                        {paidOwedLabel ? (
                          <div className="text-[11px] font-inter font-medium text-warning">
                            {paidOwedLabel}
                          </div>
                        ) : null}
                      </td>
                      <td className="py-3 px-4 align-middle whitespace-nowrap text-xs text-muted">
                        {dateLabel ?? "—"}
                      </td>
                      <td className="py-3 px-4 align-middle text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setEditingRecord(record)}
                            className="inline-flex min-h-[34px] items-center justify-center rounded-full border border-border bg-surface px-3 py-1 text-xs font-medium text-foreground hover:border-border-strong hover:text-accent transition-colors cursor-pointer"
                          >
                            {t("records.actions.edit")}
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeletingRecord(record)}
                            className="inline-flex min-h-[34px] items-center justify-center rounded-full border border-error/30 bg-error/10 px-3 py-1 text-xs font-medium text-error hover:bg-error/15 transition-colors cursor-pointer"
                          >
                            {t("records.actions.delete")}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Stacked Cards */}
          <div className="space-y-2.5 md:hidden">
            {displayedItems.map((record) => {
              const badgeLabel = isEventType(record.event_type)
                ? t(`records.badges.${record.event_type}`)
                : record.event_type;
              const primaryLabel = formatRecordPrimaryLabel(record);
              const secondaryLabel = renderSecondaryText(record);
              const quantityLabel = formatRecordQuantity(record);
              const amountInfo = extractRecordAmount(record);
              const paidOwedLabel =
                record.event_type === "sale"
                  ? formatSalePaidOwedCompact(record.data, t)
                  : null;
              const dateLabel = extractRecordDate(record);

              return (
                <div
                  key={record.id}
                  className="rounded-xl border border-border bg-background/50 p-3.5 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${getTypeBadgeClass(record.event_type)}`}
                    >
                      {badgeLabel}
                    </span>
                    <span className="text-[11px] text-muted">
                      {dateLabel ?? "—"}
                    </span>
                  </div>

                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-foreground break-words">
                        {primaryLabel}
                      </div>
                      {secondaryLabel ? (
                        <div className="text-xs text-muted break-words">
                          {secondaryLabel}
                        </div>
                      ) : null}
                      {quantityLabel ? (
                        <div className="text-xs text-muted mt-0.5">
                          {t("records.columns.quantity")}: {quantityLabel}
                        </div>
                      ) : null}
                      {paidOwedLabel ? (
                        <div className="text-xs font-medium text-warning mt-0.5">
                          {paidOwedLabel}
                        </div>
                      ) : null}
                    </div>

                    {amountInfo ? (
                      <div className="font-display font-bold text-sm text-foreground shrink-0">
                        {formatAmount(amountInfo.amount, amountInfo.currency)}
                      </div>
                    ) : null}
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-2 border-t border-border/60">
                    <button
                      type="button"
                      onClick={() => setEditingRecord(record)}
                      className="inline-flex min-h-[40px] items-center justify-center rounded-full border border-border bg-surface px-4 py-1.5 text-xs font-medium text-foreground hover:border-border-strong hover:text-accent transition-colors cursor-pointer"
                    >
                      {t("records.actions.edit")}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeletingRecord(record)}
                      className="inline-flex min-h-[40px] items-center justify-center rounded-full border border-error/30 bg-error/10 px-4 py-1.5 text-xs font-medium text-error hover:bg-error/15 transition-colors cursor-pointer"
                    >
                      {t("records.actions.delete")}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : !error ? (
        <div className="rounded-xl border border-border/60 bg-background/40 p-6 text-center space-y-2">
          <div className="font-display font-medium text-sm text-foreground">
            {t("records.empty.title")}
          </div>
          <p className="text-xs text-muted max-w-md mx-auto leading-relaxed">
            {hasActiveFilters
              ? t("records.empty.filteredSubtitle")
              : t("records.empty.subtitle")}
          </p>
        </div>
      ) : null}

      {/* Pagination Footer */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-border/60">
        <div className="text-xs text-muted">
          {pagination.total > 0
            ? t("records.pagination.summary", {
                start: pagination.start,
                end: pagination.end,
                total: pagination.total,
              })
            : t("records.pagination.empty")}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setOffset(pagination.prevOffset)}
            disabled={!pagination.hasPrev || loading}
            className="inline-flex min-h-[40px] items-center justify-center rounded-full border border-border bg-surface px-4 py-1.5 text-xs font-medium text-foreground hover:border-border-strong transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {t("records.actions.previous")}
          </button>
          <button
            type="button"
            onClick={() => setOffset(pagination.nextOffset)}
            disabled={!pagination.hasNext || loading}
            className="inline-flex min-h-[40px] items-center justify-center rounded-full border border-border bg-surface px-4 py-1.5 text-xs font-medium text-foreground hover:border-border-strong transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {t("records.actions.next")}
          </button>
        </div>
      </div>

      {/* Edit Modal & Delete Confirm Dialog */}
      {editingRecord ? (
        <RecordEditModal
          key={editingRecord.id}
          record={editingRecord}
          previewMode={previewMode}
          knownStock={knownStock}
          onClose={() => setEditingRecord(null)}
          onSaved={handleRecordSaved}
        />
      ) : null}

      {deletingRecord ? (
        <RecordDeleteDialog
          key={deletingRecord.id}
          record={deletingRecord}
          previewMode={previewMode}
          onClose={() => setDeletingRecord(null)}
          onDeleted={handleRecordDeleted}
        />
      ) : null}
    </section>
  );
}
