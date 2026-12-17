"use client";

import React, { useEffect, useState } from "react";
import { deleteEvent } from "@/lib/api/client";
import type { EventRecord } from "@/lib/api/types";
import { formatAmount } from "@/lib/format";
import {
  extractRecordAmount,
  extractRecordDate,
  formatRecordPrimaryLabel,
  formatRecordQuantity,
  isEventType,
} from "@/lib/records/edit-form";
import { useTranslation } from "@/lib/i18n";

export interface RecordDeleteDialogProps {
  record: EventRecord | null;
  previewMode?: boolean;
  onClose: () => void;
  onDeleted: (eventId: string, message?: string) => void;
}

export function RecordDeleteDialog({
  record,
  previewMode = false,
  onClose,
  onDeleted,
}: RecordDeleteDialogProps) {
  const { t } = useTranslation();
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!record) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !deleting) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [record, deleting, onClose]);

  if (!record) {
    return null;
  }

  const badgeLabel = isEventType(record.event_type)
    ? t(`records.badges.${record.event_type}`)
    : record.event_type;
  const primaryLabel = formatRecordPrimaryLabel(record);
  const quantity = formatRecordQuantity(record);
  const amountInfo = extractRecordAmount(record);
  const dateLabel = extractRecordDate(record);

  const handleConfirmDelete = async () => {
    if (deleting) return;

    if (previewMode) {
      onDeleted(record.id, t("records.feedback.deleted"));
      return;
    }

    setDeleting(true);
    setError(null);

    try {
      const result = await deleteEvent(record.id);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      onDeleted(result.data.event_id, result.data.message);
    } catch {
      setError(t("validation.connectError"));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="record-delete-title"
      aria-describedby="record-delete-description"
      onClick={(e) => {
        if (e.target === e.currentTarget && !deleting) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 p-0 sm:p-4 backdrop-blur-sm animate-enter-up"
    >
      <div className="w-full max-w-md rounded-t-2xl sm:rounded-2xl border border-border bg-surface p-5 sm:p-6 shadow-2xl space-y-4 pb-[max(1.5rem,env(safe-area-inset-bottom,1.5rem))]">
        <div className="space-y-1">
          <span className="text-xs font-semibold uppercase tracking-wider text-error">
            {t("records.deleteDialog.badge")}
          </span>
          <h3
            id="record-delete-title"
            className="font-display text-lg font-bold text-foreground"
          >
            {t("records.deleteDialog.title")}
          </h3>
          <p
            id="record-delete-description"
            className="text-xs sm:text-sm text-muted leading-relaxed"
          >
            {t("records.deleteDialog.description")}
          </p>
        </div>

        <div className="rounded-xl border border-border bg-background/60 p-3.5 space-y-1.5 text-sm">
          <div className="flex items-center justify-between gap-2">
            <span className="rounded-full border border-border bg-surface-strong px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-foreground">
              {badgeLabel}
            </span>
            {dateLabel ? (
              <span className="text-xs text-muted">{dateLabel}</span>
            ) : null}
          </div>
          <div className="font-medium text-foreground break-words">
            {primaryLabel}
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
            {quantity ? <span>{quantity}</span> : null}
            {amountInfo ? (
              <span className="font-semibold text-foreground">
                {formatAmount(amountInfo.amount, amountInfo.currency)}
              </span>
            ) : null}
          </div>
        </div>

        {error ? (
          <p
            className="rounded-xl border border-error/40 bg-error/10 px-3.5 py-2.5 text-sm text-foreground"
            role="alert"
          >
            {error}
          </p>
        ) : null}

        <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5 sm:gap-3 pt-2 border-t border-border">
          <button
            type="button"
            onClick={onClose}
            disabled={deleting}
            className="w-full sm:w-auto inline-flex items-center justify-center rounded-full border border-border px-5 py-2.5 min-h-[44px] text-xs font-medium text-muted hover:text-foreground transition-colors active:scale-95 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {t("records.deleteDialog.cancel")}
          </button>

          <button
            type="button"
            onClick={() => void handleConfirmDelete()}
            disabled={deleting}
            aria-busy={deleting}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-full bg-error hover:opacity-90 px-5 py-2.5 min-h-[44px] text-xs font-semibold text-white transition-colors active:scale-95 cursor-pointer shadow-sm disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {deleting ? (
              <>
                <span
                  className="inline-block size-3.5 shrink-0 animate-spin rounded-full border-2 border-white border-t-transparent"
                  aria-hidden="true"
                />
                <span>{t("records.deleteDialog.deleting")}</span>
              </>
            ) : (
              t("records.deleteDialog.confirm")
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
