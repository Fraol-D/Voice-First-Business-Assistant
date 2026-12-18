"use client";

import React from "react";
import { useTranslation } from "@/lib/i18n";
import type { InsufficientStockDetails } from "@/lib/api/types";
import {
  formatInsufficientStockMessage,
  type StockWarning,
} from "@/lib/assistant/stock-guard";
import type { UndoStatus } from "@/lib/records/undo";

export interface SaleExpenseCardProps {
  type?: "sale" | "sale_return" | "expense" | "debt_payment";
  headline: string; // e.g. "3 shirts · ETB 900" or "Transport · ETB 400"
  timestamp?: string;
  subtitle?: string;
  creditSummary?: string | null;
  conversionSummary?: string | null;
  undoStatus?: UndoStatus;
  undoError?: string | null;
  onUndo?: () => void;
}

export function SaleExpenseCard({
  type = "sale",
  headline,
  timestamp,
  subtitle,
  creditSummary,
  conversionSummary,
  undoStatus,
  undoError,
  onUndo,
}: SaleExpenseCardProps) {
  const { t } = useTranslation();
  const isSale = type === "sale";
  const isSaleReturn = type === "sale_return";
  const isDebtPayment = type === "debt_payment";
  const resolvedTimestamp = timestamp ?? t("common.justNow");
  const isUndone = undoStatus === "undone";
  const isUndoing = undoStatus === "undoing";

  return (
    <div className={`assistant-card w-full ${isUndone ? "opacity-75" : ""}`}>
      <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 mb-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`assistant-card-badge shrink-0 ${
              isUndone
                ? "badge-expense"
                : isSale
                  ? "badge-sale"
                  : isSaleReturn
                    ? "badge-clarification"
                    : isDebtPayment
                      ? "badge-inventory"
                      : "badge-expense"
            }`}
          >
            {isSale && !isUndone && (
              <span
                className="w-1.5 h-1.5 rounded-full bg-[#FE6904] animate-pulse"
                aria-hidden="true"
              />
            )}
            {isSale
              ? t("cards.saleRecorded")
              : isSaleReturn
                ? t("cards.saleReturnRecorded")
                : isDebtPayment
                  ? t("cards.debtPaymentRecorded")
                  : t("cards.expenseRecorded")}
          </span>
          {isUndone ? (
            <span className="inline-flex items-center rounded-full border border-border bg-surface-strong px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted">
              {t("records.undo.undoneBadge")}
            </span>
          ) : null}
        </div>
        <span className="card-timestamp shrink-0">{resolvedTimestamp}</span>
      </div>
      <div className={`card-amount break-words ${isUndone ? "line-through text-muted" : ""}`}>
        {headline}
      </div>
      {!isUndone && conversionSummary ? (
        <p className="text-xs text-muted mt-1 font-inter break-words">
          {conversionSummary}
        </p>
      ) : null}
      {!isUndone && creditSummary ? (
        <p className="text-xs font-medium text-warning mt-1.5 font-inter break-words">
          {creditSummary}
        </p>
      ) : null}
      {isUndone ? (
        <p className="text-xs text-muted mt-1.5 font-inter break-words">
          {t("records.undo.undoneNote")}
        </p>
      ) : subtitle ? (
        <p className="text-xs text-muted mt-1.5 font-inter break-words">{subtitle}</p>
      ) : (
        <p className="text-xs text-muted mt-1.5 font-inter break-words">
          {isSale
            ? t("cards.salesBalanceNote")
            : isSaleReturn
              ? t("cards.saleReturnNote")
              : isDebtPayment
                ? t("cards.debtPaymentRecorded")
                : t("cards.expenseLogsNote")}
        </p>
      )}

      {onUndo && !isUndone ? (
        <div className="mt-3 pt-2.5 border-t border-border/70 flex flex-wrap items-center justify-between gap-2">
          {undoError ? (
            <p className="text-xs text-error font-inter break-words" role="alert">
              {undoError}
            </p>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={onUndo}
            disabled={isUndoing}
            aria-busy={isUndoing}
            className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-full border border-border bg-surface-subtle px-3.5 py-1 text-xs font-medium text-muted hover:border-border-strong hover:text-foreground transition-colors active:scale-95 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isUndoing ? (
              <>
                <span
                  className="inline-block size-3 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent"
                  aria-hidden="true"
                />
                <span>{t("records.undo.undoing")}</span>
              </>
            ) : (
              t("records.undo.button")
            )}
          </button>
        </div>
      ) : null}
    </div>
  );
}

export interface InventoryCardProps {
  countText: string; // e.g. "17 shirts remaining"
  statusBadgeText?: string; // e.g. "In Stock"
  timestamp?: string;
  subtitle?: string;
}

export function InventoryCard({
  countText,
  statusBadgeText,
  timestamp,
  subtitle,
}: InventoryCardProps) {
  const { t } = useTranslation();
  const resolvedBadgeText = statusBadgeText ?? t("cards.inStock");
  const resolvedTimestamp = timestamp ?? t("cards.liveCount");
  const resolvedSubtitle = subtitle ?? t("cards.currentInventoryLevel");

  return (
    <div className="assistant-card w-full">
      <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 mb-2">
        <span className="assistant-card-badge badge-inventory shrink-0">{t("cards.inventory")}</span>
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <span className="badge-status-stock inline-flex items-center gap-1.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-400 dark:border-emerald-800/40 px-2.5 py-0.5 text-[0.6875rem] font-semibold tracking-wide">
            <span
              className="badge-status-stock-dot w-1.5 h-1.5 rounded-full bg-[#16A34A] dark:bg-emerald-400"
              aria-hidden="true"
            />
            {resolvedBadgeText}
          </span>
          <span className="card-timestamp shrink-0">{resolvedTimestamp}</span>
        </div>
      </div>
      <div className="card-amount break-words">{countText}</div>
      <p className="text-xs text-muted mt-1.5 font-inter break-words">{resolvedSubtitle}</p>
    </div>
  );
}

export interface ClarificationCardProps {
  question: string;
  options: string[];
  onSelectOption?: (option: string) => void;
  onCancel?: () => void;
  disabled?: boolean;
  timestamp?: string;
}

export function ClarificationCard({
  question,
  options,
  onSelectOption,
  onCancel,
  disabled = false,
  timestamp,
}: ClarificationCardProps) {
  const { t } = useTranslation();
  const resolvedTimestamp = timestamp ?? t("assistant.needsInput");
  const hasActions = options.length > 0 || Boolean(onCancel);

  return (
    <div className="assistant-card w-full">
      <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 mb-2">
        <span className="assistant-card-badge badge-clarification shrink-0">
          {t("cards.needsClarification")}
        </span>
        <span className="card-timestamp shrink-0">{resolvedTimestamp}</span>
      </div>
      <p className="text-sm sm:text-base text-foreground font-inter mb-3 leading-relaxed break-words">
        {question}
      </p>
      {hasActions ? (
        <div className="flex flex-wrap gap-2 pt-1">
          {options.map((option) => (
            <button
              key={option}
              type="button"
              disabled={disabled}
              onClick={() => onSelectOption?.(option)}
              className="card-option-btn min-h-[44px] px-4 py-2.5 active:scale-95 touch-manipulation break-words text-left disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {option}
            </button>
          ))}
          {onCancel ? (
            <button
              type="button"
              disabled={disabled}
              onClick={onCancel}
              className="inline-flex items-center justify-center rounded-full border border-border px-4 py-2.5 min-h-[44px] text-xs font-medium text-muted hover:text-foreground hover:border-border-strong transition-colors active:scale-95 touch-manipulation cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {t("common.cancel")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export interface UpdateConfirmationCardProps {
  changesSummary: string;
  message?: string;
  status: "pending" | "saving" | "confirmed" | "cancelled";
  stockWarning?: StockWarning | null;
  oversellConflict?: InsufficientStockDetails | null;
  error?: string | null;
  timestamp?: string;
  onConfirm?: () => void;
  onRecordAnyway?: () => void;
  onCancel?: () => void;
}

export function UpdateConfirmationCard({
  changesSummary,
  message,
  status,
  stockWarning,
  oversellConflict,
  error,
  timestamp,
  onConfirm,
  onRecordAnyway,
  onCancel,
}: UpdateConfirmationCardProps) {
  const { t } = useTranslation();
  const resolvedTimestamp = timestamp ?? t("common.justNow");
  const isSaving = status === "saving";
  const isDone = status === "confirmed" || status === "cancelled";

  const badgeLabel =
    status === "confirmed"
      ? t("correction.updatedBadge")
      : status === "cancelled"
        ? t("assistant.cancelled")
        : t("correction.badge");

  return (
    <div className={`assistant-card w-full ${status === "cancelled" ? "opacity-75" : ""}`}>
      <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 mb-2">
        <span
          className={`assistant-card-badge shrink-0 ${
            status === "confirmed"
              ? "badge-sale"
              : status === "cancelled"
                ? "badge-expense"
                : "badge-clarification"
          }`}
        >
          {badgeLabel}
        </span>
        <span className="card-timestamp shrink-0">{resolvedTimestamp}</span>
      </div>

      <p className="text-sm sm:text-base text-foreground font-inter font-medium leading-relaxed break-words">
        {message || t("correction.title")}
      </p>

      {changesSummary ? (
        <div className="mt-2 rounded-xl border border-border bg-surface-subtle px-3 py-2 text-xs sm:text-sm text-foreground font-inter break-words">
          {changesSummary}
        </div>
      ) : null}

      {!isDone && !oversellConflict && stockWarning ? (
        <div
          className="mt-2.5 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground font-inter space-y-0.5"
          role="status"
        >
          <div className="font-semibold text-warning uppercase tracking-wider text-[10px]">
            {t("stockGuard.warningBadge")}
          </div>
          <p>{formatInsufficientStockMessage(stockWarning, t)}</p>
        </div>
      ) : null}

      {!isDone && oversellConflict ? (
        <div
          className="mt-2.5 rounded-xl border border-warning/50 bg-warning/15 px-3 py-2 text-xs sm:text-sm text-foreground font-inter"
          role="alert"
        >
          {formatInsufficientStockMessage(oversellConflict, t)}
        </div>
      ) : null}

      {error && !oversellConflict ? (
        <p
          className="mt-2.5 rounded-xl border border-error/40 bg-error/10 px-3 py-2 text-xs sm:text-sm text-foreground font-inter"
          role="alert"
        >
          {error}
        </p>
      ) : null}

      {status === "confirmed" ? (
        <p className="text-xs text-muted mt-2 font-inter">
          {t("correction.appliedNote")}
        </p>
      ) : status === "cancelled" && !error ? (
        <p className="text-xs text-muted mt-2 font-inter">
          {t("correction.cancelledNote")}
        </p>
      ) : null}

      {!isDone ? (
        <div className="mt-3 pt-2.5 border-t border-border/70 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            disabled={isSaving}
            onClick={onCancel}
            className="inline-flex items-center justify-center rounded-full border border-border px-4 py-2 min-h-[40px] text-xs font-medium text-muted hover:text-foreground hover:border-border-strong transition-colors active:scale-95 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {t("common.cancel")}
          </button>

          {oversellConflict ? (
            <button
              type="button"
              disabled={isSaving}
              aria-busy={isSaving}
              onClick={onRecordAnyway}
              className="inline-flex items-center justify-center gap-1.5 rounded-full bg-warning hover:opacity-90 px-4 py-2 min-h-[40px] text-xs font-semibold text-white transition-colors active:scale-95 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {isSaving ? (
                <>
                  <span
                    className="inline-block size-3 shrink-0 animate-spin rounded-full border-2 border-white border-t-transparent"
                    aria-hidden="true"
                  />
                  <span>{t("correction.saving")}</span>
                </>
              ) : (
                t("stockGuard.recordAnyway")
              )}
            </button>
          ) : (
            <button
              type="button"
              disabled={isSaving}
              aria-busy={isSaving}
              onClick={onConfirm}
              className="inline-flex items-center justify-center gap-1.5 rounded-full bg-accent hover:opacity-90 px-4 py-2 min-h-[40px] text-xs font-semibold text-white transition-colors active:scale-95 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {isSaving ? (
                <>
                  <span
                    className="inline-block size-3 shrink-0 animate-spin rounded-full border-2 border-white border-t-transparent"
                    aria-hidden="true"
                  />
                  <span>{t("correction.saving")}</span>
                </>
              ) : (
                t("correction.confirm")
              )}
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}
