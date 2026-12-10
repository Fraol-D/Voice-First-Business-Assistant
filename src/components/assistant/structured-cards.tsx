"use client";

import React from "react";
import { useTranslation } from "@/lib/i18n";

export interface SaleExpenseCardProps {
  type?: "sale" | "expense";
  headline: string; // e.g. "3 shirts · ETB 900" or "Transport · ETB 400"
  timestamp?: string;
  subtitle?: string;
}

export function SaleExpenseCard({
  type = "sale",
  headline,
  timestamp,
  subtitle,
}: SaleExpenseCardProps) {
  const { t } = useTranslation();
  const isSale = type === "sale";
  const resolvedTimestamp = timestamp ?? t("common.justNow");

  return (
    <div className="assistant-card w-full">
      <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 mb-2">
        <span
          className={`assistant-card-badge shrink-0 ${
            isSale ? "badge-sale" : "badge-expense"
          }`}
        >
          {isSale && (
            <span
              className="w-1.5 h-1.5 rounded-full bg-[#FE6904] animate-pulse"
              aria-hidden="true"
            />
          )}
          {isSale ? t("cards.saleRecorded") : t("cards.expenseRecorded")}
        </span>
        <span className="card-timestamp shrink-0">{resolvedTimestamp}</span>
      </div>
      <div className="card-amount break-words">{headline}</div>
      {subtitle ? (
        <p className="text-xs text-muted mt-1.5 font-inter break-words">{subtitle}</p>
      ) : (
        <p className="text-xs text-muted mt-1.5 font-inter break-words">
          {isSale ? t("cards.salesBalanceNote") : t("cards.expenseLogsNote")}
        </p>
      )}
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
