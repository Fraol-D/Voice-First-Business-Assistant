"use client";

import React, { useEffect, useState, type FormEvent } from "react";
import { isInsufficientStockFailure, updateEvent } from "@/lib/api/client";
import type {
  EventRecord,
  EventType,
  InsufficientStockDetails,
  LowStockItem,
} from "@/lib/api/types";
import {
  checkSaleOversellWarning,
  formatInsufficientStockMessage,
} from "@/lib/assistant/stock-guard";
import { formatAmount } from "@/lib/format";
import { extractSalePaymentBreakdown } from "@/lib/records/credit";
import {
  createEditFormValues,
  isEventType,
  validateAndBuildEventData,
  type RecordEditFormValues,
} from "@/lib/records/edit-form";
import { useTranslation } from "@/lib/i18n";

const INPUT_CLASS =
  "w-full min-h-[44px] rounded-xl border border-border bg-surface-subtle px-3.5 py-2.5 text-base sm:text-sm text-foreground outline-none focus:border-accent transition-colors";

export interface RecordEditModalProps {
  record: EventRecord | null;
  previewMode?: boolean;
  knownStock?: readonly LowStockItem[];
  onClose: () => void;
  onSaved: (updated: EventRecord, message?: string) => void;
}

export function RecordEditModal({
  record,
  previewMode = false,
  knownStock = [],
  onClose,
  onSaved,
}: RecordEditModalProps) {
  const { t } = useTranslation();
  const [values, setValues] = useState<RecordEditFormValues>(() =>
    record && isEventType(record.event_type)
      ? createEditFormValues(record.event_type, record.data ?? {})
      : createEditFormValues("sale", {}),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [oversellConflict, setOversellConflict] =
    useState<InsufficientStockDetails | null>(null);

  useEffect(() => {
    if (!record) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [record, submitting, onClose]);

  if (!record || !isEventType(record.event_type)) {
    return null;
  }

  const eventType: EventType = record.event_type;
  const typeLabel = t(`manualModal.types.${eventType}`);

  const updateField = <K extends keyof RecordEditFormValues>(
    field: K,
    nextValue: RecordEditFormValues[K],
  ) => {
    setValues((prev) => ({ ...prev, [field]: nextValue }));
    if (error) {
      setError(null);
    }
    if (oversellConflict) {
      setOversellConflict(null);
    }
  };

  const saleBreakdown =
    eventType === "sale"
      ? extractSalePaymentBreakdown({
          amount: values.amount,
          paid_amount: values.paid_amount,
          currency: values.currency || "ETB",
        })
      : null;

  const sameItemPriorQty =
    eventType === "sale" &&
    typeof record.data?.item === "string" &&
    record.data.item.trim().toLowerCase() === values.item.trim().toLowerCase() &&
    typeof record.data?.quantity === "number" &&
    Number.isFinite(record.data.quantity)
      ? record.data.quantity
      : undefined;

  const stockWarning =
    !oversellConflict && eventType === "sale"
      ? checkSaleOversellWarning({
          eventType,
          data: { item: values.item, quantity: values.quantity },
          knownStock,
          previousQuantityForSameItem: sameItemPriorQty,
        })
      : null;

  const submitEdit = async (options?: { allowOversell?: boolean }) => {
    if (submitting) return;

    const built = validateAndBuildEventData(
      eventType,
      values,
      record.data ?? {},
    );
    if (!built.ok) {
      const translated = t(built.error.messageKey);
      setError(
        translated !== built.error.messageKey
          ? translated
          : built.error.fallbackMessage,
      );
      setOversellConflict(null);
      return;
    }

    if (previewMode) {
      onSaved(
        {
          ...record,
          data: built.data,
          updated_at: new Date().toISOString(),
        },
        t("records.feedback.updated"),
      );
      return;
    }

    setSubmitting(true);
    setError(null);
    setOversellConflict(null);

    try {
      const result = await updateEvent(
        record.id,
        built.data,
        undefined,
        options?.allowOversell ? { allowOversell: true } : undefined,
      );
      if (!result.ok) {
        if (isInsufficientStockFailure(result)) {
          setOversellConflict(result.details);
          return;
        }
        setError(result.message);
        return;
      }
      onSaved(result.data.event, result.data.message);
    } catch {
      setError(t("validation.connectError"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await submitEdit();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="record-edit-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 p-0 sm:p-4 backdrop-blur-sm animate-enter-up"
    >
      <div className="max-h-[88vh] sm:max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-2xl sm:rounded-2xl border border-border bg-surface p-4 sm:p-6 shadow-2xl pb-[max(1.5rem,env(safe-area-inset-bottom,1.5rem))]">
        <div className="flex items-center justify-between border-b border-border pb-3 mb-4">
          <div>
            <span className="text-xs font-semibold uppercase tracking-wider text-accent">
              {t("records.editModal.badge")}
            </span>
            <h3
              id="record-edit-title"
              className="font-display text-lg font-bold text-foreground mt-0.5"
            >
              {t("records.editModal.title", { type: typeLabel })}
            </h3>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="inline-flex min-w-[44px] min-h-[44px] size-11 items-center justify-center rounded-full text-muted hover:text-foreground hover:bg-surface-strong transition-colors cursor-pointer active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
            aria-label={t("records.editModal.close")}
          >
            <svg
              className="w-5 h-5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 font-inter text-sm">
          {eventType === "expense" ? (
            <>
              <div>
                <label
                  className="block text-xs text-muted mb-1.5"
                  htmlFor="edit-description"
                >
                  {t("manualModal.description")}
                </label>
                <input
                  id="edit-description"
                  type="text"
                  value={values.description}
                  onChange={(e) => updateField("description", e.target.value)}
                  placeholder={t("manualModal.descriptionPlaceholder")}
                  disabled={submitting}
                  className={INPUT_CLASS}
                />
              </div>

              <div>
                <label
                  className="block text-xs text-muted mb-1.5"
                  htmlFor="edit-category"
                >
                  {t("manualModal.category")}
                </label>
                <input
                  id="edit-category"
                  type="text"
                  value={values.category}
                  onChange={(e) => updateField("category", e.target.value)}
                  disabled={submitting}
                  className={INPUT_CLASS}
                />
              </div>
            </>
          ) : null}

          {eventType === "sale" ||
          eventType === "sale_return" ||
          eventType === "purchase" ||
          eventType === "inventory_adjustment" ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  className="block text-xs text-muted mb-1.5"
                  htmlFor="edit-item"
                >
                  {t("manualModal.item")}
                </label>
                <input
                  id="edit-item"
                  type="text"
                  value={values.item}
                  onChange={(e) => updateField("item", e.target.value)}
                  placeholder={t("manualModal.itemPlaceholder")}
                  disabled={submitting}
                  className={INPUT_CLASS}
                />
              </div>

              <div>
                <label
                  className="block text-xs text-muted mb-1.5"
                  htmlFor="edit-quantity"
                >
                  {t("manualModal.quantity")}
                </label>
                <input
                  id="edit-quantity"
                  type="number"
                  step="any"
                  value={values.quantity}
                  onChange={(e) => updateField("quantity", e.target.value)}
                  placeholder={
                    eventType === "inventory_adjustment"
                      ? t("manualModal.quantityPlaceholderAdj")
                      : t("manualModal.quantityPlaceholderSale")
                  }
                  disabled={submitting}
                  className={INPUT_CLASS}
                />
              </div>
            </div>
          ) : null}

          {eventType !== "inventory_adjustment" ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label
                  className="block text-xs text-muted mb-1.5"
                  htmlFor="edit-amount"
                >
                  {t("records.editModal.amount")}
                </label>
                <input
                  id="edit-amount"
                  type="number"
                  step="any"
                  value={values.amount}
                  onChange={(e) => updateField("amount", e.target.value)}
                  placeholder={t("manualModal.amountPlaceholder")}
                  disabled={submitting}
                  className={INPUT_CLASS}
                />
              </div>

              <div>
                <label
                  className="block text-xs text-muted mb-1.5"
                  htmlFor="edit-currency"
                >
                  {t("records.editModal.currency")}
                </label>
                <input
                  id="edit-currency"
                  type="text"
                  maxLength={3}
                  value={values.currency}
                  onChange={(e) =>
                    updateField("currency", e.target.value.toUpperCase())
                  }
                  placeholder={t("records.editModal.currencyPlaceholder")}
                  disabled={submitting}
                  className={`${INPUT_CLASS} uppercase`}
                />
              </div>
            </div>
          ) : null}

          {eventType === "sale" ? (
            <div>
              <label
                className="block text-xs text-muted mb-1.5"
                htmlFor="edit-paid-amount"
              >
                {t("records.editModal.paidAmount")}
              </label>
              <input
                id="edit-paid-amount"
                type="number"
                step="any"
                min="0"
                value={values.paid_amount}
                onChange={(e) => updateField("paid_amount", e.target.value)}
                placeholder={t("records.editModal.paidAmountPlaceholder")}
                disabled={submitting}
                className={INPUT_CLASS}
              />
              {saleBreakdown && saleBreakdown.isCredit ? (
                <p className="mt-1 text-xs text-warning">
                  {t("manualModal.paidAmountHint", {
                    owed: formatAmount(
                      saleBreakdown.owedAmount,
                      saleBreakdown.currency,
                    ),
                  })}
                </p>
              ) : null}
            </div>
          ) : null}

          {eventType === "sale" ||
          eventType === "sale_return" ||
          eventType === "customer_debt" ||
          eventType === "debt_payment" ? (
            <div>
              <label
                className="block text-xs text-muted mb-1.5"
                htmlFor="edit-customer"
              >
                {eventType === "sale"
                  ? saleBreakdown && saleBreakdown.isCredit
                    ? t("manualModal.customerRequiredForCredit")
                    : t("manualModal.customerOptional")
                  : eventType === "sale_return"
                    ? t("manualModal.customerOptional")
                    : t("manualModal.customer")}
              </label>
              <input
                id="edit-customer"
                type="text"
                value={values.customer}
                onChange={(e) => updateField("customer", e.target.value)}
                placeholder={t("manualModal.customerPlaceholder")}
                disabled={submitting}
                className={INPUT_CLASS}
              />
            </div>
          ) : null}

          {eventType === "debt_payment" ? (
            <div>
              <label
                className="block text-xs text-muted mb-1.5"
                htmlFor="edit-note"
              >
                {t("records.editModal.note")}
              </label>
              <input
                id="edit-note"
                type="text"
                value={values.note}
                onChange={(e) => updateField("note", e.target.value)}
                placeholder={t("records.editModal.notePlaceholder")}
                disabled={submitting}
                className={INPUT_CLASS}
              />
            </div>
          ) : null}

          {eventType === "purchase" ? (
            <div>
              <label
                className="block text-xs text-muted mb-1.5"
                htmlFor="edit-supplier"
              >
                {t("manualModal.supplier")}
              </label>
              <input
                id="edit-supplier"
                type="text"
                value={values.supplier}
                onChange={(e) => updateField("supplier", e.target.value)}
                disabled={submitting}
                className={INPUT_CLASS}
              />
            </div>
          ) : null}

          {eventType === "inventory_adjustment" ? (
            <div>
              <label
                className="block text-xs text-muted mb-1.5"
                htmlFor="edit-reason"
              >
                {t("manualModal.reason")}
              </label>
              <input
                id="edit-reason"
                type="text"
                value={values.reason}
                onChange={(e) => updateField("reason", e.target.value)}
                placeholder={t("manualModal.reasonPlaceholder")}
                disabled={submitting}
                className={INPUT_CLASS}
              />
            </div>
          ) : null}

          {eventType === "customer_debt" ? (
            <div>
              <label
                className="block text-xs text-muted mb-1.5"
                htmlFor="edit-direction"
              >
                {t("manualModal.debtDirection")}
              </label>
              <select
                id="edit-direction"
                value={values.direction}
                onChange={(e) => updateField("direction", e.target.value)}
                disabled={submitting}
                className={INPUT_CLASS}
              >
                <option value="owed_to_business">
                  {t("cards.debtDirectionOwedToBusiness")}
                </option>
                <option value="owed_by_business">
                  {t("cards.debtDirectionOwedByBusiness")}
                </option>
              </select>
            </div>
          ) : null}

          <div>
            <label
              className="block text-xs text-muted mb-1.5"
              htmlFor="edit-date"
            >
              {t("records.editModal.date")}
            </label>
            <input
              id="edit-date"
              type="date"
              value={values.date}
              onChange={(e) => updateField("date", e.target.value)}
              disabled={submitting}
              className={INPUT_CLASS}
            />
          </div>

          {stockWarning ? (
            <div
              className="rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-xs sm:text-sm text-foreground space-y-0.5"
              role="status"
            >
              <div className="font-semibold text-warning uppercase tracking-wider text-[10px]">
                {t("stockGuard.warningBadge")}
              </div>
              <p>{formatInsufficientStockMessage(stockWarning, t)}</p>
            </div>
          ) : null}

          {oversellConflict ? (
            <p
              className="rounded-xl border border-warning/50 bg-warning/15 px-3.5 py-2.5 text-sm text-foreground"
              role="alert"
            >
              {formatInsufficientStockMessage(oversellConflict, t)}
            </p>
          ) : error ? (
            <p
              className="rounded-xl border border-error/40 bg-error/10 px-3.5 py-2.5 text-sm text-foreground"
              role="alert"
            >
              {error}
            </p>
          ) : null}

          <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5 sm:gap-3 pt-3 border-t border-border">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="w-full sm:w-auto inline-flex items-center justify-center rounded-full border border-border px-5 py-2.5 min-h-[44px] text-xs font-medium text-muted hover:text-foreground transition-colors active:scale-95 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {t("records.editModal.cancel")}
            </button>

            {oversellConflict ? (
              <button
                type="button"
                onClick={() => void submitEdit({ allowOversell: true })}
                disabled={submitting}
                aria-busy={submitting}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-full bg-warning hover:opacity-90 border border-border px-6 py-2.5 min-h-[44px] text-xs font-semibold text-white transition-colors active:scale-95 cursor-pointer shadow-sm disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {submitting ? (
                  <>
                    <span
                      className="inline-block size-3.5 shrink-0 animate-spin rounded-full border-2 border-white border-t-transparent"
                      aria-hidden="true"
                    />
                    <span>{t("records.editModal.saving")}</span>
                  </>
                ) : (
                  t("stockGuard.recordAnyway")
                )}
              </button>
            ) : (
              <button
                type="submit"
                disabled={submitting}
                aria-busy={submitting}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-full bg-accent hover:opacity-90 border border-border px-6 py-2.5 min-h-[44px] text-xs font-semibold text-white transition-colors active:scale-95 cursor-pointer shadow-sm disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {submitting ? (
                  <>
                    <span
                      className="inline-block size-3.5 shrink-0 animate-spin rounded-full border-2 border-white border-t-transparent"
                      aria-hidden="true"
                    />
                    <span>{t("records.editModal.saving")}</span>
                  </>
                ) : (
                  t("records.editModal.save")
                )}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
