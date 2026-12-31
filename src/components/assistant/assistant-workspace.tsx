"use client";

import React, { useState, useRef, useEffect, type FormEvent } from "react";
import Link from "next/link";
import { VoiceOrb } from "./voice-orb";
import {
  AssistantVoiceControl,
  type AssistantVoiceControlHandle,
} from "@/components/voxide/assistant-voice-control";
import {
  SaleExpenseCard,
  ClarificationCard,
  UpdateConfirmationCard,
} from "./structured-cards";
import {
  bulkDeleteEvents,
  createEvent,
  deleteEvent,
  generateIdempotencyKey,
  getDashboardSummary,
  healthCheck,
  interpretText,
  isInsufficientStockFailure,
  listEvents,
  queryBusiness,
  updateEvent,
} from "@/lib/api/client";
import {
  createUndoExecutor,
  INITIAL_UNDO_STATE,
  removeRecentItem,
  type UndoState,
} from "@/lib/records/undo";
import type {
  CreateEventRequest,
  EventFieldChange,
  EventRecord,
  EventType,
  InsufficientStockDetails,
  InterpretationEventData,
  LowStockItem,
  RecentEventContext,
} from "@/lib/api/types";
import {
  decideDuplicateBeforeSave,
  DUPLICATE_CHECK_TIMEOUT_MS,
  formatDuplicateWarningMessage,
  RECENT_EVENTS_DUPLICATE_LIMIT,
} from "@/lib/assistant/duplicates";
import {
  applyLocalStockDelta,
  checkSaleOversellWarning,
  extractInventoryStockList,
  formatInsufficientStockMessage,
} from "@/lib/assistant/stock-guard";
import {
  buildRecentEventContext,
  buildSavedCardDisplay,
  clearRecentEventIfMatches,
  doesUpdateMatchRecentEvent,
  formatUpdateChangesSummary,
} from "@/lib/assistant/corrections";
import {
  extractDebtPaymentNote,
  extractSalePaymentBreakdown,
  formatDebtPaymentHeadline,
  formatSalePaymentSummary,
} from "@/lib/records/credit";
import {
  buildTextEventRequest,
  CANCELLED_BADGE_KEY,
  confirmRecordedEvent,
  extractDashboardInventoryItems,
  extractDashboardInventoryTotal,
  extractEventItemName,
  formatBulkDeleteConfirmationQuestion,
  inferBulkDeleteScope,
  isBulkDeleteConfirmationClarification,
  isBusyReply,
  isInformationalReply,
  isTextEventReady,
  mergeKnownItems,
  prepareInterpretationRequest,
  QUERY_ANSWER_BADGE_KEY,
  RECORDED_EVENT_BADGE_KEY,
  recordRecentItem,
  resolveAssistantTurn,
  resolveClarificationOptions,
  type PendingClarification,
} from "@/lib/assistant/clarification";
import {
  BUSY_BADGE_KEY,
  createBusyRetryState,
  remainingRetrySeconds,
  resolveBusyDisplayMessage,
  retryBusyMessage,
  type BusyRetryState,
} from "@/lib/assistant/busy";
import {
  extractExplicitDate,
  formatForeignCurrencySummary,
  formatSalePurchaseConfirmation,
} from "@/lib/assistant/confirmation";
import { MVP_BUSINESS_ID } from "@/lib/config";
import { formatAmount as formatCurrencyAmount } from "@/lib/format";
import { ThemeToggle } from "@/components/theme-toggle";
import { LanguageSwitcher } from "@/components/language-switcher";
import { useTranslation } from "@/lib/i18n";
import { MeriLogo } from "@/components/landing/meri-logo";
import { AuthenticatedBottomNav } from "@/components/navigation/authenticated-bottom-nav";

export type FeedItem =
  | {
      id: string;
      kind: "user";
      text: string;
      timestamp: string;
    }
  | {
      id: string;
      kind: "assistant-sale-expense";
      type: "sale" | "sale_return" | "expense" | "debt_payment";
      headline: string;
      subtitle?: string;
      creditSummary?: string | null;
      conversionSummary?: string | null;
      timestamp: string;
      eventId?: string;
      recordedItem?: string | null;
      addedRecentItem?: string | null;
      undoState?: UndoState;
    }
  | {
      id: string;
      kind: "assistant-note";
      badge: string;
      tone: "answer" | "error" | "busy";
      text: string;
      conversionSummary?: string | null;
      timestamp: string;
      queryType?: string;
      result?: unknown;
      eventId?: string;
      recordedItem?: string | null;
      addedRecentItem?: string | null;
      undoState?: UndoState;
      retryState?: BusyRetryState;
    }
  | {
      id: string;
      kind: "assistant-clarification";
      question: string;
      options: string[];
      timestamp: string;
    }
  | {
      id: string;
      kind: "assistant-update-confirm";
      eventId: string;
      eventType: EventType;
      data: InterpretationEventData;
      changes: Record<string, EventFieldChange>;
      message?: string;
      previousQuantityForSameItem?: number;
      status: "pending" | "saving" | "confirmed" | "cancelled";
      error?: string | null;
      oversellConflict?: InsufficientStockDetails | null;
      timestamp: string;
    };


const INPUT_CLASS =
  "w-full min-h-[44px] rounded-xl border border-border bg-surface-subtle px-3.5 py-2.5 text-base sm:text-sm text-foreground outline-none focus:border-accent transition-colors";

type PendingEvent = {
  request: CreateEventRequest;
  idempotencyKey: string;
  summary: string;
  headline: string;
  card: "sale" | "sale_return" | "expense" | "debt_payment" | "note";
  source?: "text" | "manual";
  isQuestion?: boolean;
};

function nextId(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function textValue(data: InterpretationEventData, key: string): string | null {
  const value = data[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function numberValue(
  data: InterpretationEventData,
  key: string,
): number | null {
  const value = data[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function formatAmount(value: number | string, currency: string | null): string {
  return formatCurrencyAmount(value, currency);
}

function pendingEventFromInterpretation(
  eventType: EventType,
  data: InterpretationEventData,
  t: (key: string, values?: Record<string, string | number | undefined | null>) => string,
  locale: string,
): PendingEvent | null {
  const currency = textValue(data, "currency")?.toUpperCase() ?? "ETB";

  if (
    eventType === "sale" ||
    eventType === "purchase" ||
    eventType === "sale_return"
  ) {
    if (!isTextEventReady(eventType, data)) return null;

    const item = textValue(data, "item") ?? "";
    const quantity = numberValue(data, "quantity") ?? 0;
    const amount = numberValue(data, "amount") ?? 0;
    const formatted = formatAmount(amount, currency);

    return {
      request: buildTextEventRequest(eventType, data, locale, MVP_BUSINESS_ID),
      idempotencyKey: generateIdempotencyKey(),
      summary: formatSalePurchaseConfirmation(eventType, data, t),
      headline:
        eventType === "sale"
          ? t("cards.saleHeadline", { quantity, item, amount: formatted })
          : eventType === "sale_return"
            ? t("cards.saleReturnHeadline", { quantity, item, amount: formatted })
            : t("cards.purchaseHeadline", { quantity, item, amount: formatted }),
      card:
        eventType === "sale"
          ? "sale"
          : eventType === "sale_return"
            ? "sale_return"
            : "note",
      source: "text",
      isQuestion: true,
    };
  }

  if (eventType === "expense") {
    if (!isTextEventReady(eventType, data)) return null;

    const description = textValue(data, "description") ?? "";
    const amount = numberValue(data, "amount") ?? 0;
    const formatted = formatAmount(amount, currency);

    return {
      request: buildTextEventRequest(eventType, data, locale, MVP_BUSINESS_ID),
      idempotencyKey: generateIdempotencyKey(),
      summary: t("cards.expenseSummary", { description, amount: formatted }),
      headline: t("cards.expenseHeadline", { description, amount: formatted }),
      card: "expense",
      source: "text",
    };
  }

  if (eventType === "inventory_adjustment") {
    if (!isTextEventReady(eventType, data)) return null;

    const item = textValue(data, "item") ?? "";
    const quantity = numberValue(data, "quantity") ?? 0;
    const reason = textValue(data, "reason") ?? "adjustment";

    return {
      request: buildTextEventRequest(eventType, data, locale, MVP_BUSINESS_ID),
      idempotencyKey: generateIdempotencyKey(),
      summary: t("cards.inventorySummary", { quantity, item, reason }),
      headline: t("cards.inventoryHeadline", { quantity, item }),
      card: "note",
      source: "text",
    };
  }

  if (eventType === "debt_payment") {
    if (!isTextEventReady(eventType, data)) return null;

    const headline = formatDebtPaymentHeadline(data, t);
    return {
      request: buildTextEventRequest(eventType, data, locale, MVP_BUSINESS_ID),
      idempotencyKey: generateIdempotencyKey(),
      summary: headline,
      headline,
      card: "debt_payment",
      source: "text",
    };
  }

  if (!isTextEventReady(eventType, data)) return null;

  const customer = textValue(data, "customer") ?? "";
  const amount = numberValue(data, "amount") ?? 0;
  const direction = textValue(data, "direction") ?? "";
  const directionLabel =
    direction === "owed_to_business"
      ? t("cards.debtDirectionOwedToBusiness")
      : t("cards.debtDirectionOwedByBusiness");
  const formatted = formatAmount(amount, currency);

  return {
    request: buildTextEventRequest(eventType, data, locale, MVP_BUSINESS_ID),
    idempotencyKey: generateIdempotencyKey(),
    summary: t("cards.debtSummary", { customer, amount: formatted, direction: directionLabel }),
    headline: t("cards.debtHeadline", { customer, amount: formatted }),
    card: "note",
    source: "text",
  };
}

function positiveNumber(
  value: string,
  label: string,
  customError?: string,
): number | string {
  const parsed = Number(value);

  if (!value.trim() || !Number.isFinite(parsed) || parsed <= 0) {
    return customError || `${label} must be greater than zero.`;
  }

  return parsed;
}

function withSelectedDate(
  data: Record<string, string | number | null>,
  date: string,
) {
  const selected = date.trim();

  if (selected) {
    data.date = selected;
  }

  return data;
}

export function AssistantWorkspace() {
  const { t, locale } = useTranslation();
  const [feedItems, setFeedItems] = useState<FeedItem[]>([]);
  const [inputText, setInputText] = useState("");
  const [voiceTranscriptReady, setVoiceTranscriptReady] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [querying, setQuerying] = useState(false);
  const [isManualModalOpen, setIsManualModalOpen] = useState(false);
  const [backendStatus, setBackendStatus] = useState<
    "ok" | "checking" | "offline"
  >("checking");
  const [manualSubmitting, setManualSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [oversellConflict, setOversellConflict] =
    useState<InsufficientStockDetails | null>(null);
  const [duplicateWarning, setDuplicateWarning] = useState<{
    duplicate: EventRecord;
    minutesAgo: number;
  } | null>(null);
  const [duplicateBypassed, setDuplicateBypassed] = useState(false);
  const [duplicateSkipped, setDuplicateSkipped] = useState(false);
  const [knownStock, setKnownStock] = useState<LowStockItem[]>([]);
  const [pendingEvent, setPendingEvent] = useState<PendingEvent | null>(null);
  const [pendingClarification, setPendingClarification] =
    useState<PendingClarification | null>(null);
  const [activeClarificationId, setActiveClarificationId] = useState<
    string | null
  >(null);

  const [manualEventType, setManualEventType] = useState<EventType>("sale");
  const [manualItem, setManualItem] = useState("");
  const [manualQuantity, setManualQuantity] = useState("");
  const [manualAmount, setManualAmount] = useState("");
  const [manualPaidAmount, setManualPaidAmount] = useState("");
  const [manualCustomer, setManualCustomer] = useState("");
  const [manualSupplier, setManualSupplier] = useState("");
  const [manualDescription, setManualDescription] = useState("");
  const [manualCategory, setManualCategory] = useState("");
  const [manualReason, setManualReason] = useState("");
  const [manualDirection, setManualDirection] =
    useState("owed_to_business");
  const [manualNote, setManualNote] = useState("");
  const [manualDate, setManualDate] = useState("");

  const [isInputFocused, setIsInputFocused] = useState(false);
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false);
  const [visualViewportHeight, setVisualViewportHeight] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const feedRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const voiceControlRef = useRef<AssistantVoiceControlHandle | null>(null);
  const busyRef = useRef(false);
  const confirmedEventRef = useRef<PendingEvent | null>(null);
  const knownItemsRef = useRef<string[]>([]);
  const knownItemsTotalRef = useRef<number | null>(null);
  const recentItemsRef = useRef<string[]>([]);
  const recentEventRef = useRef<RecentEventContext | null>(null);
  const feedItemsRef = useRef<FeedItem[]>([]);
  const undoExecutorRef = useRef<ReturnType<typeof createUndoExecutor> | null>(
    null,
  );

  useEffect(() => {
    feedItemsRef.current = feedItems;
  }, [feedItems]);

  const hasActiveRetryCountdown = feedItems.some(
    (item) =>
      item.kind === "assistant-note" &&
      item.retryState !== undefined &&
      remainingRetrySeconds(item.retryState, nowMs) > 0,
  );

  useEffect(() => {
    if (!hasActiveRetryCountdown) return;
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [hasActiveRetryCountdown]);

  function refreshInventorySnapshot() {
    getDashboardSummary()
      .then((res) => {
        if (!res.ok) return;
        setKnownStock(extractInventoryStockList(res.data));
        const inventoryItems = extractDashboardInventoryItems(res.data);
        if (inventoryItems.length > 0) {
          knownItemsRef.current = mergeKnownItems(
            inventoryItems,
            recentItemsRef.current,
          );
        }
        const inventoryTotal = extractDashboardInventoryTotal(res.data);
        if (inventoryTotal !== undefined) {
          knownItemsTotalRef.current = Math.max(
            inventoryTotal,
            knownItemsRef.current.length,
          );
        }
      })
      .catch(() => {
        // Non-blocking best-effort inventory refresh.
      });
  }

  useEffect(() => {
    let active = true;
    getDashboardSummary()
      .then((res) => {
        if (!active || !res.ok) return;
        setKnownStock(extractInventoryStockList(res.data));
        const inventoryItems = extractDashboardInventoryItems(res.data);
        if (inventoryItems.length > 0) {
          knownItemsRef.current = mergeKnownItems(
            inventoryItems,
            recentItemsRef.current,
          );
        }
        const inventoryTotal = extractDashboardInventoryTotal(res.data);
        if (inventoryTotal !== undefined) {
          knownItemsTotalRef.current = Math.max(
            inventoryTotal,
            knownItemsRef.current.length,
          );
        }
      })
      .catch(() => {
        // Non-blocking best-effort inventory seed for /interpret context.
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !window.visualViewport) return;

    const vv = window.visualViewport;

    const handleResize = () => {
      const isKeyboard = window.innerHeight - vv.height > 150;
      setIsKeyboardOpen(isKeyboard);
      setVisualViewportHeight(vv.height);
    };

    handleResize();
    vv.addEventListener("resize", handleResize);

    return () => vv.removeEventListener("resize", handleResize);
  }, []);

  useEffect(() => {
    let active = true;

    const runHealthCheck = () => {
      healthCheck()
        .then((res) => {
          if (!active) return;

          setBackendStatus(
            res.ok && res.data.status === "ok" ? "ok" : "offline",
          );
        })
        .catch(() => {
          if (active) setBackendStatus("offline");
        });
    };

    runHealthCheck();

    const intervalId = window.setInterval(runHealthCheck, 15000);
    window.addEventListener("focus", runHealthCheck);

    return () => {
      active = false;
      window.clearInterval(intervalId);
      window.removeEventListener("focus", runHealthCheck);
    };
  }, []);

  const scrollToBottom = () => {
    if (feedRef.current) {
      feedRef.current.scrollTo({
        top: feedRef.current.scrollHeight,
        behavior: "smooth",
      });
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      scrollToBottom();
    }, 50);

    return () => clearTimeout(timer);
  }, [feedItems, querying]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;

    const handleNativeInput = () => {
      setInputText(el.value);
    };

    el.addEventListener("input", handleNativeInput);

    return () => {
      el.removeEventListener("input", handleNativeInput);
    };
  }, []);

  function pushFeed(item: FeedItem) {
    setFeedItems((prev) => [...prev, item]);
  }

  function pushBusyFeedItem(
    rawMessage: string | undefined,
    lastText: string,
    retryAfterSeconds?: number,
  ) {
    const now = Date.now();
    setNowMs(now);
    pushFeed({
      id: nextId("busy"),
      kind: "assistant-note",
      badge: t(BUSY_BADGE_KEY),
      tone: "busy",
      text: resolveBusyDisplayMessage(rawMessage, t("assistant.busyMessage")),
      timestamp: t("common.justNow"),
      retryState: createBusyRetryState(lastText, retryAfterSeconds, now),
    });
  }

  async function submitText(raw: string) {
    const trimmed = raw.trim();

    if (!trimmed || busyRef.current) return;

    busyRef.current = true;
    setQuerying(true);

    pushFeed({
      id: nextId("user"),
      kind: "user",
      text: trimmed,
      timestamp: t("common.justNow"),
    });

    requestAnimationFrame(() => {
      scrollToBottom();
    });

    setInputText("");
    setVoiceTranscriptReady(false);

    if (inputRef.current) {
      inputRef.current.value = "";
    }

    try {
      const prepared = prepareInterpretationRequest(
        pendingClarification,
        trimmed,
        {
          knownItems: knownItemsRef.current,
          ...(knownItemsTotalRef.current !== null
            ? { knownItemsTotal: knownItemsTotalRef.current }
            : {}),
          recentItems: recentItemsRef.current,
          recentEvent: recentEventRef.current,
        },
      );

      if (prepared.cancelledPending) {
        setPendingClarification(null);
        setActiveClarificationId(null);
        pushFeed({
          id: nextId("cancelled"),
          kind: "assistant-note",
          badge: t(CANCELLED_BADGE_KEY),
          tone: "answer",
          text: t("assistant.cancelledMessage"),
          timestamp: t("common.justNow"),
        });
        return;
      }

      if (prepared.abandonedPending) {
        setPendingClarification(null);
        setActiveClarificationId(null);
      }

      const result = await interpretText(
        prepared.text,
        locale,
        prepared.context,
      );

      if (!result.ok) {
        if (result.kind === "busy") {
          pushBusyFeedItem(result.message, trimmed, result.retry_after_seconds);
          return;
        }
        if (result.kind === "clarification") {
          if (isBusyReply({ reply_kind: result.reply_kind })) {
            pushBusyFeedItem(result.message, trimmed, result.retry_after_seconds);
          } else if (
            isInformationalReply({
              question: result.message,
              missing_fields: result.missing_fields,
              reply_kind: result.reply_kind,
            })
          ) {
            setPendingClarification(null);
            setActiveClarificationId(null);
            pushFeed({
              id: nextId("answer"),
              kind: "assistant-note",
              badge: t(QUERY_ANSWER_BADGE_KEY),
              tone: "answer",
              text: result.message,
              timestamp: t("common.justNow"),
            });
          } else {
            pushFeed({
              id: nextId("clarification"),
              kind: "assistant-clarification",
              question: result.message,
              options: resolveClarificationOptions({
                question: result.message,
                missing_fields: result.missing_fields,
                options: result.options,
              }),
              timestamp: t("assistant.needsInput"),
            });
          }
        } else {
          pushFeed({
            id: nextId("error"),
            kind: "assistant-note",
            badge: t("assistant.couldNotComplete"),
            tone: "error",
            text: result.message,
            timestamp: t("common.justNow"),
          });
        }

        return;
      }

      const resolution = resolveAssistantTurn({
        userText: trimmed,
        continues: prepared.continues,
        interpretation: result.data,
      });

      if (resolution.action === "clarification") {
        let displayQuestion = resolution.question;

        if (isBulkDeleteConfirmationClarification(resolution.pending)) {
          const inferred = inferBulkDeleteScope(
            resolution.pending.originalText,
            resolution.question,
          );
          try {
            const countRes = await listEvents(
              inferred.types
                ? { limit: 1, types: inferred.types }
                : { limit: 1 },
              undefined,
              { timeoutMs: 5_000 },
            );
            if (countRes.ok) {
              displayQuestion = formatBulkDeleteConfirmationQuestion(
                resolution.question,
                countRes.data.total,
                inferred.scope,
              );
            }
          } catch {
            // Fall back cleanly to the engine's base question if count fetch fails.
          }
        }

        const clarificationId = nextId("clarification");
        setPendingClarification(resolution.pending);
        setActiveClarificationId(clarificationId);

        pushFeed({
          id: clarificationId,
          kind: "assistant-clarification",
          question: displayQuestion,
          options: resolution.options,
          timestamp: t("assistant.needsInput"),
        });

        return;
      }

      if (resolution.action === "busy") {
        pushBusyFeedItem(
          resolution.text,
          trimmed,
          resolution.retryAfterSeconds,
        );
        return;
      }

      setPendingClarification(null);
      setActiveClarificationId(null);

      if (resolution.action === "info") {
        pushFeed({
          id: nextId("answer"),
          kind: "assistant-note",
          badge: t(QUERY_ANSWER_BADGE_KEY),
          tone: "answer",
          text: resolution.text,
          timestamp: t("common.justNow"),
        });
        return;
      }

      if (resolution.action === "await_confirmation") {
        const event = pendingEventFromInterpretation(
          resolution.eventType,
          resolution.data,
          t,
          locale,
        );

        if (!event) {
          pushFeed({
            id: nextId("error"),
            kind: "assistant-note",
            badge: t("assistant.couldNotComplete"),
            tone: "error",
            text: t("assistant.engineIncompleteError"),
            timestamp: t("common.justNow"),
          });

          return;
        }

        setFormError(null);
        setOversellConflict(null);
        setDuplicateWarning(null);
        setDuplicateBypassed(false);
        setDuplicateSkipped(false);
        setPendingEvent(event);
        setIsManualModalOpen(true);
        return;
      }

      if (resolution.action === "await_update_confirmation") {
        const matched = doesUpdateMatchRecentEvent(
          resolution.eventId,
          recentEventRef.current,
        );
        if (!matched) {
          pushFeed({
            id: nextId("answer"),
            kind: "assistant-note",
            badge: t(QUERY_ANSWER_BADGE_KEY),
            tone: "answer",
            text: t("correction.unknownRecord"),
            timestamp: t("common.justNow"),
          });
          return;
        }

        const currentRecent = recentEventRef.current;
        const sameItemSale =
          resolution.eventType === "sale" &&
          currentRecent?.event_type === "sale" &&
          typeof currentRecent.item === "string" &&
          typeof resolution.data.item === "string" &&
          currentRecent.item.trim().toLowerCase() ===
            resolution.data.item.trim().toLowerCase();

        pushFeed({
          id: nextId("update-confirm"),
          kind: "assistant-update-confirm",
          eventId: resolution.eventId,
          eventType: resolution.eventType,
          data: resolution.data,
          changes: resolution.changes,
          message: resolution.message,
          previousQuantityForSameItem:
            sameItemSale && typeof currentRecent?.quantity === "number"
              ? currentRecent.quantity
              : undefined,
          status: "pending",
          timestamp: t("common.justNow"),
        });
        return;
      }

      if (resolution.action === "bulk_delete") {
        if (resolution.confirmed !== true) {
          pushFeed({
            id: nextId("cancelled"),
            kind: "assistant-note",
            badge: t(CANCELLED_BADGE_KEY),
            tone: "answer",
            text: t("assistant.cancelledMessage"),
            timestamp: t("common.justNow"),
          });
          return;
        }

        const deleteRes = await bulkDeleteEvents({
          confirm: true,
          types: resolution.eventTypes ?? undefined,
        });

        if (!deleteRes.ok) {
          pushFeed({
            id: nextId("error"),
            kind: "assistant-note",
            badge: t("assistant.couldNotComplete"),
            tone: "error",
            text: deleteRes.message,
            timestamp: t("common.justNow"),
          });
          return;
        }

        if (
          !resolution.eventTypes ||
          resolution.eventTypes.length === 0
        ) {
          recentEventRef.current = null;
          knownItemsRef.current = [];
          knownItemsTotalRef.current = 0;
          recentItemsRef.current = [];
          setKnownStock([]);
        } else if (
          recentEventRef.current &&
          resolution.eventTypes.includes(recentEventRef.current.event_type)
        ) {
          recentEventRef.current = null;
        }
        void refreshInventorySnapshot();

        pushFeed({
          id: nextId("answer"),
          kind: "assistant-note",
          badge: t(QUERY_ANSWER_BADGE_KEY),
          tone: "answer",
          text: deleteRes.data.message,
          timestamp: t("common.justNow"),
        });
        return;
      }

      const queryResult = await queryBusiness({
        business_id: MVP_BUSINESS_ID,
        language: locale,
        query: resolution.query,
      });

      if (!queryResult.ok) {
        if (queryResult.kind === "clarification") {
          if (
            isInformationalReply({
              question: queryResult.message,
              missing_fields: queryResult.missing_fields,
              reply_kind: queryResult.reply_kind,
            })
          ) {
            pushFeed({
              id: nextId("answer"),
              kind: "assistant-note",
              badge: t(QUERY_ANSWER_BADGE_KEY),
              tone: "answer",
              text: queryResult.message,
              timestamp: t("common.justNow"),
            });
          } else {
            pushFeed({
              id: nextId("clarification"),
              kind: "assistant-clarification",
              question: queryResult.message,
              options: resolveClarificationOptions({
                question: queryResult.message,
                missing_fields: queryResult.missing_fields,
                options: queryResult.options,
              }),
              timestamp: t("assistant.needsInput"),
            });
          }
        } else {
          pushFeed({
            id: nextId("error"),
            kind: "assistant-note",
            badge: t("assistant.couldNotComplete"),
            tone: "error",
            text: queryResult.message,
            timestamp: t("common.justNow"),
          });
        }

        return;
      }

      pushFeed({
        id: nextId("answer"),
        kind: "assistant-note",
        badge: t(QUERY_ANSWER_BADGE_KEY),
        tone: "answer",
        text: queryResult.data.message,
        timestamp: t("common.justNow"),
        queryType: queryResult.data.query_type,
        result: queryResult.data.result,
      });
    } finally {
      busyRef.current = false;
      setQuerying(false);
    }
  }

  const handleChatSubmit = (e?: FormEvent) => {
    if (e) e.preventDefault();

    const rawVal = inputRef.current
      ? inputRef.current.value
      : inputText;

    void submitText(rawVal || inputText);
  };

  // Fallback voice transcripts reuse the typed-message path (interpret -> confirm).
  const handleVoiceTranscript = (text: string) => {
    void submitText(text);
  };

  // On-device TinyASR populates #chat-input for quick review/edit before submitText.
  const handleVoiceTranscriptDraft = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setInputText(trimmed);
    setVoiceTranscriptReady(true);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        el.value = trimmed;
        el.focus();
        el.setSelectionRange(trimmed.length, trimmed.length);
      }
    });
  };

  const focusTextInput = () => {
    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  };

  const handleClarificationOption = (option: string) => {
    void submitText(option);
  };

  async function handleRetryBusyMessage(
    feedItemId: string,
    retryState: BusyRetryState,
  ) {
    if (busyRef.current) return;
    await retryBusyMessage(retryState, async (text) => {
      setFeedItems((prev) =>
        prev.map((entry) =>
          entry.id === feedItemId && entry.kind === "assistant-note"
            ? { ...entry, retryState: undefined }
            : entry,
        ),
      );
      await submitText(text);
    });
  }

  const handleCancelClarification = () => {
    if (busyRef.current || !pendingClarification) return;
    setPendingClarification(null);
    setActiveClarificationId(null);
    pushFeed({
      id: nextId("cancelled"),
      kind: "assistant-note",
      badge: t(CANCELLED_BADGE_KEY),
      tone: "answer",
      text: t("assistant.cancelledMessage"),
      timestamp: t("common.justNow"),
    });
  };

  function buildManualEvent(): PendingEvent | { error: string } {
    const data: Record<string, string | number | null> = {};

    withSelectedDate(data, manualDate);

    if (
      manualEventType === "sale" ||
      manualEventType === "purchase" ||
      manualEventType === "sale_return"
    ) {
      const item = manualItem.trim();

      if (!item) return { error: t("validation.enterItem") };

      const quantity = positiveNumber(manualQuantity, "Quantity", t("validation.enterQuantity"));

      if (typeof quantity === "string") {
        return { error: quantity };
      }

      const amount = positiveNumber(manualAmount, "Amount", t("validation.enterAmount"));

      if (typeof amount === "string") {
        return { error: amount };
      }

      data.item = item;
      data.quantity = quantity;
      data.amount = amount;
      data.currency = "ETB";

      if (manualEventType === "sale") {
        const customer = manualCustomer.trim();
        const rawPaid = manualPaidAmount.trim();

        if (rawPaid !== "") {
          const paid = Number(rawPaid);
          if (!Number.isFinite(paid) || paid < 0) {
            return { error: t("records.validation.invalidPaidAmount") };
          }
          if (paid > amount) {
            return { error: t("records.validation.paidExceedsAmount") };
          }
          if (paid < amount && !customer) {
            return { error: t("records.validation.customerRequiredForCredit") };
          }
          data.paid_amount = paid;
        }

        if (customer) data.customer = customer;

        return {
          request: {
            business_id: MVP_BUSINESS_ID,
            language: locale,
            event_type: "sale",
            data,
          },
          idempotencyKey: generateIdempotencyKey(),
          summary: formatSalePurchaseConfirmation("sale", data, t),
          headline: t("cards.saleHeadline", { quantity, item, amount: formatAmount(amount, "ETB") }),
          card: "sale",
          source: "manual",
          isQuestion: true,
        };
      }

      if (manualEventType === "sale_return") {
        const customer = manualCustomer.trim();
        if (customer) data.customer = customer;

        return {
          request: {
            business_id: MVP_BUSINESS_ID,
            language: locale,
            event_type: "sale_return",
            data,
          },
          idempotencyKey: generateIdempotencyKey(),
          summary: formatSalePurchaseConfirmation("sale_return", data, t),
          headline: t("cards.saleReturnHeadline", {
            quantity,
            item,
            amount: formatAmount(amount, "ETB"),
          }),
          card: "sale_return",
          source: "manual",
          isQuestion: true,
        };
      }

      const supplier = manualSupplier.trim();

      if (supplier) data.supplier = supplier;

      return {
        request: {
          business_id: MVP_BUSINESS_ID,
          language: locale,
          event_type: "purchase",
          data,
        },
        idempotencyKey: generateIdempotencyKey(),
        summary: formatSalePurchaseConfirmation("purchase", data, t),
        headline: t("cards.purchaseHeadline", { quantity, item, amount: formatAmount(amount, "ETB") }),
        card: "note",
        source: "manual",
        isQuestion: true,
      };
    }

    if (manualEventType === "expense") {
      const description = manualDescription.trim();

      if (!description) {
        return { error: t("validation.enterExpenseDesc") };
      }

      const amount = positiveNumber(manualAmount, "Amount", t("validation.enterAmount"));

      if (typeof amount === "string") {
        return { error: amount };
      }

      data.description = description;
      data.amount = amount;
      data.currency = "ETB";

      const category = manualCategory.trim();

      if (category) data.category = category;

      return {
        request: {
          business_id: MVP_BUSINESS_ID,
          language: locale,
          event_type: "expense",
          data,
        },
        idempotencyKey: generateIdempotencyKey(),
        summary: t("cards.expenseSummary", { description, amount: formatAmount(amount, "ETB") }),
        headline: t("cards.expenseHeadline", { description, amount: formatAmount(amount, "ETB") }),
        card: "expense",
      };
    }

    if (manualEventType === "inventory_adjustment") {
      const item = manualItem.trim();

      if (!item) return { error: t("validation.enterItem") };

      const reason = manualReason.trim();

      if (!reason) {
        return { error: t("validation.enterReason") };
      }

      const quantity = Number(manualQuantity);

      if (
        !manualQuantity.trim() ||
        !Number.isFinite(quantity) ||
        quantity === 0
      ) {
        return {
          error: t("validation.enterAdjustmentQuantity"),
        };
      }

      data.item = item;
      data.quantity = quantity;
      data.reason = reason;

      return {
        request: {
          business_id: MVP_BUSINESS_ID,
          language: locale,
          event_type: "inventory_adjustment",
          data,
        },
        idempotencyKey: generateIdempotencyKey(),
        summary: t("cards.inventorySummary", { quantity, item, reason }),
        headline: t("cards.inventoryHeadline", { quantity, item }),
        card: "note",
      };
    }

    if (manualEventType === "debt_payment") {
      const customer = manualCustomer.trim();

      if (!customer) {
        return { error: t("validation.enterCustomer") };
      }

      const amount = positiveNumber(manualAmount, "Amount", t("validation.enterAmount"));

      if (typeof amount === "string") {
        return { error: amount };
      }

      data.customer = customer;
      data.amount = amount;
      data.currency = "ETB";

      const note = manualNote.trim();
      if (note) data.note = note;

      const headline = formatDebtPaymentHeadline(data, t);

      return {
        request: {
          business_id: MVP_BUSINESS_ID,
          language: locale,
          event_type: "debt_payment",
          data,
        },
        idempotencyKey: generateIdempotencyKey(),
        summary: headline,
        headline,
        card: "debt_payment",
        source: "manual",
      };
    }

    const customer = manualCustomer.trim();

    if (!customer) {
      return { error: t("validation.enterCustomer") };
    }

    const amount = positiveNumber(manualAmount, "Amount", t("validation.enterAmount"));

    if (typeof amount === "string") {
      return { error: amount };
    }

    if (
      manualDirection !== "owed_to_business" &&
      manualDirection !== "owed_by_business"
    ) {
      return {
        error: t("validation.chooseDebtDirection"),
      };
    }

    data.customer = customer;
    data.amount = amount;
    data.currency = "ETB";
    data.direction = manualDirection;
    const directionLabel =
      manualDirection === "owed_to_business"
        ? t("cards.debtDirectionOwedToBusiness")
        : t("cards.debtDirectionOwedByBusiness");

    return {
      request: {
        business_id: MVP_BUSINESS_ID,
        language: locale,
        event_type: "customer_debt",
        data,
      },
      idempotencyKey: generateIdempotencyKey(),
      summary: t("cards.debtSummary", { customer, amount: formatAmount(amount, "ETB"), direction: directionLabel }),
      headline: t("cards.debtHeadline", { customer, amount: formatAmount(amount, "ETB") }),
      card: "note",
    };
  }

  function handleReview(event: FormEvent) {
    event.preventDefault();

    const built = buildManualEvent();

    if ("error" in built) {
      setFormError(built.error);
      setOversellConflict(null);
      setDuplicateWarning(null);
      setDuplicateBypassed(false);
      setDuplicateSkipped(false);
      setPendingEvent(null);
      setPendingClarification(null);
      setActiveClarificationId(null);
      return;
    }

    setFormError(null);
    setOversellConflict(null);
    setDuplicateWarning(null);
    setDuplicateBypassed(false);
    setDuplicateSkipped(false);
    setPendingEvent(built);
  }

  async function confirmManualEvent(options?: {
    allowOversell?: boolean;
    skipDuplicateCheck?: boolean;
  }) {
    if (!pendingEvent || busyRef.current) return;
    if (confirmedEventRef.current === pendingEvent) return;
    if (duplicateSkipped) return;

    busyRef.current = true;
    setManualSubmitting(true);
    setFormError(null);
    setOversellConflict(null);

    const bypassDuplicateCheck =
      Boolean(options?.skipDuplicateCheck) ||
      Boolean(options?.allowOversell) ||
      duplicateBypassed;

    if (options?.skipDuplicateCheck) {
      setDuplicateWarning(null);
      setDuplicateBypassed(true);
    }

    try {
      const duplicateDecision = await decideDuplicateBeforeSave({
        candidate: {
          event_type: pendingEvent.request.event_type,
          data: pendingEvent.request.data,
        },
        bypassDuplicateCheck,
        fetchRecentEvents: (fetchOpts) =>
          listEvents({ limit: RECENT_EVENTS_DUPLICATE_LIMIT }, undefined, {
            timeoutMs: fetchOpts?.timeoutMs ?? DUPLICATE_CHECK_TIMEOUT_MS,
            signal: fetchOpts?.signal,
          }),
      });

      if (duplicateDecision.action === "warn") {
        setDuplicateWarning({
          duplicate: duplicateDecision.duplicate,
          minutesAgo: duplicateDecision.minutesAgo,
        });
        return;
      }

      const result = options?.allowOversell
        ? await confirmRecordedEvent(
            pendingEvent.request,
            (req, headers, opts) =>
              createEvent(req, headers, { ...opts, allowOversell: true }),
            pendingEvent.idempotencyKey,
          )
        : await confirmRecordedEvent(
            pendingEvent.request,
            createEvent,
            pendingEvent.idempotencyKey,
          );

      if (!result.ok) {
        setFormError(result.message);

        if (isInsufficientStockFailure(result)) {
          setOversellConflict(result.details);
          return;
        }

        if (result.kind === "clarification") {
          if (
            isInformationalReply({
              question: result.message,
              missing_fields: result.missing_fields,
              reply_kind: result.reply_kind,
            })
          ) {
            setPendingClarification(null);
            setActiveClarificationId(null);
            pushFeed({
              id: nextId("answer"),
              kind: "assistant-note",
              badge: t(QUERY_ANSWER_BADGE_KEY),
              tone: "answer",
              text: result.message,
              timestamp: t("common.justNow"),
            });
          } else {
            pushFeed({
              id: nextId("clarification"),
              kind: "assistant-clarification",
              question: result.message,
              options: resolveClarificationOptions({
                question: result.message,
                missing_fields: result.missing_fields,
                options: result.options,
              }),
              timestamp: t("assistant.needsInput"),
            });
          }
        }

        return;
      }

      confirmedEventRef.current = pendingEvent;
      const savedEvent = result.data.event;
      const recordedEventId = savedEvent.id;
      const recordedItem = extractEventItemName(pendingEvent.request);
      recentEventRef.current = buildRecentEventContext(savedEvent);
      setKnownStock((prev) =>
        applyLocalStockDelta(
          prev,
          pendingEvent.request.event_type,
          savedEvent.data,
          1,
        ),
      );
      void refreshInventorySnapshot();

      let addedRecentItem: string | null = null;
      if (recordedItem) {
        const alreadyRecent = recentItemsRef.current.some(
          (entry) => entry.trim().toLowerCase() === recordedItem.toLowerCase(),
        );
        if (!alreadyRecent) {
          addedRecentItem = recordedItem;
        }
        recentItemsRef.current = recordRecentItem(
          recentItemsRef.current,
          recordedItem,
        );
        const prevKnownCount = knownItemsRef.current.length;
        knownItemsRef.current = mergeKnownItems(knownItemsRef.current, [
          recordedItem,
        ]);
        const addedCount = knownItemsRef.current.length - prevKnownCount;
        if (addedCount > 0) {
          knownItemsTotalRef.current =
            (knownItemsTotalRef.current ?? prevKnownCount) + addedCount;
        } else if (
          knownItemsTotalRef.current === null &&
          knownItemsRef.current.length > 0
        ) {
          knownItemsTotalRef.current = knownItemsRef.current.length;
        }
      }

      const display = buildSavedCardDisplay(savedEvent, result.data.message, t);

      if (pendingEvent.card === "note") {
        pushFeed({
          id: nextId("event"),
          kind: "assistant-note",
          badge: t(RECORDED_EVENT_BADGE_KEY),
          tone: "answer",
          text: display.noteText,
          conversionSummary: display.conversionSummary,
          timestamp: t("common.justNow"),
          eventId: recordedEventId,
          recordedItem,
          addedRecentItem,
          undoState: INITIAL_UNDO_STATE,
        });
      } else {
        const paymentNote =
          pendingEvent.card === "debt_payment"
            ? extractDebtPaymentNote(savedEvent.data)
            : null;
        pushFeed({
          id: nextId("event"),
          kind: "assistant-sale-expense",
          type: pendingEvent.card,
          headline: display.headline || pendingEvent.headline,
          creditSummary: display.creditSummary,
          conversionSummary: display.conversionSummary,
          subtitle: paymentNote
            ? t("records.details.note", { value: paymentNote })
            : result.data.message,
          timestamp: t("common.justNow"),
          eventId: recordedEventId,
          recordedItem,
          addedRecentItem,
          undoState: INITIAL_UNDO_STATE,
        });
      }

      setPendingEvent(null);
      setOversellConflict(null);
      setDuplicateWarning(null);
      setDuplicateBypassed(false);
      setDuplicateSkipped(false);
      setIsManualModalOpen(false);
      setManualItem("");
      setManualQuantity("");
      setManualAmount("");
      setManualPaidAmount("");
      setManualCustomer("");
      setManualSupplier("");
      setManualDescription("");
      setManualCategory("");
      setManualReason("");
      setManualDirection("owed_to_business");
      setManualNote("");
      setManualDate("");
    } catch {
      setFormError(
        t("validation.connectError"),
      );
    } finally {
      busyRef.current = false;
      setManualSubmitting(false);
    }
  }

  function closeManual() {
    if (manualSubmitting) return;

    setIsManualModalOpen(false);
    setPendingEvent(null);
    setFormError(null);
    setOversellConflict(null);
    setDuplicateWarning(null);
    setDuplicateBypassed(false);
    setDuplicateSkipped(false);
  }

  function handleSkipDuplicate() {
    if (manualSubmitting || !pendingEvent || duplicateSkipped) return;

    setDuplicateWarning(null);
    setDuplicateSkipped(true);
    pushFeed({
      id: nextId("skipped"),
      kind: "assistant-note",
      badge: t("duplicateGuard.skippedBadge"),
      tone: "answer",
      text: t("duplicateGuard.skippedNote"),
      timestamp: t("common.justNow"),
    });
  }

  async function handleConfirmUpdate(
    feedItemId: string,
    options?: { allowOversell?: boolean },
  ) {
    if (busyRef.current) return;
    const target = feedItemsRef.current.find(
      (entry): entry is Extract<FeedItem, { kind: "assistant-update-confirm" }> =>
        entry.id === feedItemId && entry.kind === "assistant-update-confirm",
    );
    if (!target || target.status !== "pending") return;

    busyRef.current = true;
    setFeedItems((prev) =>
      prev.map((entry) =>
        entry.id === feedItemId && entry.kind === "assistant-update-confirm"
          ? { ...entry, status: "saving", error: null, oversellConflict: null }
          : entry,
      ),
    );

    try {
      const result = await updateEvent(
        target.eventId,
        target.data,
        undefined,
        options?.allowOversell ? { allowOversell: true } : undefined,
      );

      if (!result.ok) {
        if (isInsufficientStockFailure(result)) {
          setFeedItems((prev) =>
            prev.map((entry) =>
              entry.id === feedItemId && entry.kind === "assistant-update-confirm"
                ? {
                    ...entry,
                    status: "pending",
                    error: null,
                    oversellConflict: result.details,
                  }
                : entry,
            ),
          );
          return;
        }

        if (result.status === 404 || result.code === "NOT_FOUND") {
          recentEventRef.current = clearRecentEventIfMatches(
            recentEventRef.current,
            target.eventId,
          );
          setFeedItems((prev) =>
            prev.map((entry) =>
              entry.id === feedItemId && entry.kind === "assistant-update-confirm"
                ? {
                    ...entry,
                    status: "cancelled",
                    error: t("correction.recordMissing"),
                    oversellConflict: null,
                  }
                : entry,
            ),
          );
          return;
        }

        setFeedItems((prev) =>
          prev.map((entry) =>
            entry.id === feedItemId && entry.kind === "assistant-update-confirm"
              ? {
                  ...entry,
                  status: "pending",
                  error: result.message,
                  oversellConflict: null,
                }
              : entry,
          ),
        );
        return;
      }

      const updatedEvent = result.data.event;
      recentEventRef.current = buildRecentEventContext(updatedEvent);
      const display = buildSavedCardDisplay(updatedEvent, result.data.message, t);
      const paymentNote =
        updatedEvent.event_type === "debt_payment"
          ? extractDebtPaymentNote(updatedEvent.data)
          : null;

      setFeedItems((prev) =>
        prev.map((entry) => {
          if (entry.id === feedItemId && entry.kind === "assistant-update-confirm") {
            return {
              ...entry,
              status: "confirmed",
              error: null,
              oversellConflict: null,
            };
          }
          if (
            entry.kind === "assistant-sale-expense" &&
            entry.eventId === updatedEvent.id
          ) {
            return {
              ...entry,
              headline: display.headline,
              creditSummary: display.creditSummary,
              conversionSummary: display.conversionSummary,
              subtitle: paymentNote
                ? t("records.details.note", { value: paymentNote })
                : result.data.message,
              recordedItem: display.recordedItem,
            };
          }
          if (
            entry.kind === "assistant-note" &&
            entry.eventId === updatedEvent.id
          ) {
            return {
              ...entry,
              text: display.noteText,
              conversionSummary: display.conversionSummary,
              recordedItem: display.recordedItem,
            };
          }
          return entry;
        }),
      );

      void refreshInventorySnapshot();
    } catch {
      setFeedItems((prev) =>
        prev.map((entry) =>
          entry.id === feedItemId && entry.kind === "assistant-update-confirm"
            ? {
                ...entry,
                status: "pending",
                error: t("validation.connectError"),
                oversellConflict: null,
              }
            : entry,
        ),
      );
    } finally {
      busyRef.current = false;
    }
  }

  function handleCancelUpdate(feedItemId: string) {
    setFeedItems((prev) =>
      prev.map((entry) =>
        entry.id === feedItemId &&
        entry.kind === "assistant-update-confirm" &&
        entry.status === "pending"
          ? { ...entry, status: "cancelled", error: null, oversellConflict: null }
          : entry,
      ),
    );
  }

  async function handleUndoRecordedEvent(
    feedItemId: string,
    eventId: string,
    addedRecentItem?: string | null,
  ) {
    if (!undoExecutorRef.current) {
      undoExecutorRef.current = createUndoExecutor((id) => deleteEvent(id));
    }
    const executor = undoExecutorRef.current;

    const outcome = await executor.execute(eventId, (nextState) => {
      setFeedItems((prev) =>
        prev.map((entry) =>
          entry.id === feedItemId &&
          (entry.kind === "assistant-sale-expense" ||
            entry.kind === "assistant-note")
            ? { ...entry, undoState: nextState }
            : entry,
        ),
      );
    });

    if (outcome.executed && outcome.state.status === "undone") {
      recentEventRef.current = clearRecentEventIfMatches(
        recentEventRef.current,
        eventId,
      );
      void refreshInventorySnapshot();

      if (addedRecentItem) {
        const targetKey = addedRecentItem.trim().toLowerCase();
        const stillActiveInFeed = feedItemsRef.current.some(
          (entry) =>
            entry.id !== feedItemId &&
            (entry.kind === "assistant-sale-expense" ||
              entry.kind === "assistant-note") &&
            Boolean(entry.eventId) &&
            entry.undoState?.status !== "undone" &&
            entry.recordedItem?.trim().toLowerCase() === targetKey,
        );
        if (!stillActiveInFeed) {
          recentItemsRef.current = removeRecentItem(
            recentItemsRef.current,
            addedRecentItem,
          );
        }
      }
    }
  }

  const hasInputText = inputText.trim().length > 0;
  const busy = querying || manualSubmitting;
  const hasConversation = feedItems.length > 0;

  return (
    <div
      id="assistant-shell"
      className="flex h-[100dvh] max-h-[100dvh] min-h-0 flex-col overflow-hidden overscroll-none bg-background text-foreground transition-colors duration-200 selection:bg-accent/30"
      style={
        isKeyboardOpen && visualViewportHeight
          ? { height: `${visualViewportHeight}px`, maxHeight: `${visualViewportHeight}px` }
          : undefined
      }
    >
      <header className="sticky top-0 z-30 shrink-0 bg-background pt-[env(safe-area-inset-top,0px)] transition-colors duration-200">
        <div className="mx-auto flex h-14 w-full max-w-4xl items-center justify-between px-3 sm:px-6">
          <div className="flex items-center gap-2">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 text-muted hover:text-foreground transition-colors p-1 -ml-1 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              aria-label={t("assistant.backToHome")}
            >
              <svg
                className="w-4 h-4 shrink-0"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M15 19l-7-7 7-7"
                />
              </svg>
              <MeriLogo compact={false} />
            </Link>
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5">
            <div
              className="flex items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-1.5 text-xs text-muted"
              aria-live="polite"
              title={
                backendStatus === "ok"
                  ? t("assistant.connected")
                  : backendStatus === "checking"
                    ? t("assistant.checking")
                    : t("assistant.offlineTitle")
              }
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  backendStatus === "ok"
                    ? "bg-[#16A34A]"
                    : backendStatus === "checking"
                      ? "bg-amber-400 animate-pulse"
                      : "bg-foreground/30"
                }`}
                aria-hidden="true"
              />
              <span className="font-inter text-[11px] sm:text-xs hidden md:inline">
                {backendStatus === "ok"
                  ? t("assistant.connected")
                  : backendStatus === "checking"
                    ? t("assistant.checking")
                    : t("assistant.unavailable")}
              </span>
            </div>

            <Link
              href="/dashboard"
              className="hidden md:inline-flex min-h-[44px] items-center justify-center rounded-full border border-border px-3.5 py-1.5 text-xs font-medium text-foreground hover:border-border-strong hover:text-accent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              Dashboard
            </Link>

            <button
              type="button"
              onClick={() => setIsManualModalOpen(true)}
              aria-label={t("assistant.recordManually")}
              title={t("assistant.recordManually")}
              className="inline-flex min-w-[44px] min-h-[44px] size-11 items-center justify-center rounded-full border border-border bg-surface text-foreground transition-all duration-200 hover:border-border-strong hover:text-accent active:scale-95 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <svg
                className="size-5"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M12 4.5v15m7.5-7.5h-15"
                />
              </svg>
            </button>

            <LanguageSwitcher variant="compact" />
            <ThemeToggle />

            <Link
              href="/settings#profile"
              className="relative inline-flex min-w-[44px] min-h-[44px] size-11 items-center justify-center rounded-full border border-border bg-surface text-foreground transition-all duration-200 hover:border-border-strong hover:text-accent active:scale-95 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              aria-label="Profile and Settings"
              title="Profile & Settings"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="size-4 sm:size-5"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                <circle cx="12" cy="7" r="4" />
              </svg>
            </Link>
          </div>
        </div>
      </header>

      <div className="relative flex-1 flex flex-col min-h-0 w-full max-w-4xl mx-auto overflow-hidden">
        <div
          className={`hidden shrink-0 bg-background transition-all duration-500 sm:block ${
            hasConversation
              ? "pointer-events-none max-h-0 -translate-y-2 translate-x-[35vw] scale-50 overflow-hidden opacity-0"
              : "max-h-[190px] overflow-hidden"
          }`}
        >
          <VoiceOrb
            isListening={isListening || busy}
            className={`transition-transform duration-500 ${
              hasConversation
                ? "origin-center"
                : ""
            }`}
            onToggle={() => {
              if (busy) return;
              voiceControlRef.current?.toggle();
            }}
          />
        </div>

        <div
          id="assistant-feed"
          ref={feedRef}
          className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain px-3 sm:px-6 py-3 sm:py-4 space-y-3 sm:space-y-4 custom-scrollbar"
          style={{ WebkitOverflowScrolling: "touch" }}
          aria-live="polite"
        >
          {feedItems.length === 0 && !querying && (
            <p className="py-8 text-center text-sm font-inter text-muted">
              {t("assistant.emptyFeed")}
            </p>
          )}

          {feedItems.map((item) => {
            if (item.kind === "user") {
              return (
                <div
                  key={item.id}
                  className="flex justify-end animate-enter-up"
                >
                  <div className="user-feed-bubble max-w-[85%] sm:max-w-[70%]">
                    {item.text}
                  </div>
                </div>
              );
            }

            if (item.kind === "assistant-sale-expense") {
              const itemEventId = item.eventId;
              return (
                <div
                  key={item.id}
                  className="flex flex-col gap-2 max-w-[95%] sm:max-w-[85%] animate-enter-up"
                >
                  <SaleExpenseCard
                    type={item.type}
                    headline={item.headline}
                    subtitle={item.subtitle}
                    creditSummary={item.creditSummary}
                    conversionSummary={item.conversionSummary}
                    timestamp={item.timestamp}
                    undoStatus={item.undoState?.status}
                    undoError={item.undoState?.error}
                    onUndo={
                      itemEventId
                        ? () =>
                            void handleUndoRecordedEvent(
                              item.id,
                              itemEventId,
                              item.addedRecentItem,
                            )
                        : undefined
                    }
                  />
                </div>
              );
            }

            if (item.kind === "assistant-note") {
              const itemEventId = item.eventId;
              const isUndone = item.undoState?.status === "undone";
              const isUndoing = item.undoState?.status === "undoing";
              const itemRetryState = item.retryState;
              const retryRemaining = itemRetryState
                ? remainingRetrySeconds(itemRetryState, nowMs)
                : 0;
              const retryDisabled = busy || retryRemaining > 0;

              return (
                <div
                  key={item.id}
                  className="flex flex-col gap-2 max-w-[95%] sm:max-w-[85%] animate-enter-up"
                >
                  <div
                    className={`assistant-card w-full ${
                      isUndone ? "opacity-75" : ""
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 mb-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`assistant-card-badge shrink-0 ${
                            item.tone === "error"
                              ? "badge-clarification"
                              : "badge-inventory"
                          }`}
                        >
                          {item.badge}
                        </span>
                        {isUndone ? (
                          <span className="inline-flex items-center rounded-full border border-border bg-surface-strong px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted">
                            {t("records.undo.undoneBadge")}
                          </span>
                        ) : null}
                      </div>
                      <span className="card-timestamp shrink-0">
                        {item.timestamp}
                      </span>
                    </div>

                    <p
                      className={`text-sm sm:text-base font-inter leading-relaxed break-words ${
                        isUndone
                          ? "line-through text-muted"
                          : "text-foreground"
                      }`}
                    >
                      {item.text}
                    </p>

                    {!isUndone && item.conversionSummary ? (
                      <p className="text-xs text-muted mt-1 font-inter break-words">
                        {item.conversionSummary}
                      </p>
                    ) : null}

                    {isUndone ? (
                      <p className="text-xs text-muted mt-1.5 font-inter">
                        {t("records.undo.undoneNote")}
                      </p>
                    ) : null}

                    {itemRetryState ? (
                      <div className="mt-3 pt-2.5 border-t border-border/70 flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            void handleRetryBusyMessage(item.id, itemRetryState)
                          }
                          disabled={retryDisabled}
                          className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-full border border-border bg-surface-subtle px-3.5 py-1 text-xs font-medium text-foreground hover:border-border-strong hover:text-accent transition-colors active:scale-95 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {retryRemaining > 0
                            ? t("assistant.tryAgainIn", { seconds: retryRemaining })
                            : t("assistant.tryAgain")}
                        </button>
                      </div>
                    ) : null}

                    {itemEventId && !isUndone ? (
                      <div className="mt-3 pt-2.5 border-t border-border/70 flex flex-wrap items-center justify-between gap-2">
                        {item.undoState?.error ? (
                          <p
                            className="text-xs text-error font-inter break-words"
                            role="alert"
                          >
                            {item.undoState.error}
                          </p>
                        ) : (
                          <span />
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            void handleUndoRecordedEvent(
                              item.id,
                              itemEventId,
                              item.addedRecentItem,
                            )
                          }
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
                </div>
              );
            }

            if (item.kind === "assistant-clarification") {
              const isActiveClarification =
                pendingClarification !== null &&
                item.id === activeClarificationId;

              return (
                <div
                  key={item.id}
                  className="flex flex-col gap-2 max-w-[95%] sm:max-w-[85%] animate-enter-up"
                >
                  <ClarificationCard
                    question={item.question}
                    options={item.options}
                    onSelectOption={
                      isActiveClarification
                        ? handleClarificationOption
                        : undefined
                    }
                    onCancel={
                      isActiveClarification
                        ? handleCancelClarification
                        : undefined
                    }
                    disabled={busy || !isActiveClarification}
                    timestamp={item.timestamp}
                  />
                </div>
              );
            }

            if (item.kind === "assistant-update-confirm") {
              const changesSummary = formatUpdateChangesSummary(
                item.changes,
                item.data,
                t,
              );
              const stockWarning =
                item.status === "pending" && !item.oversellConflict
                  ? checkSaleOversellWarning({
                      eventType: item.eventType,
                      data: item.data,
                      knownStock,
                      previousQuantityForSameItem:
                        item.previousQuantityForSameItem,
                    })
                  : null;

              return (
                <div
                  key={item.id}
                  className="flex flex-col gap-2 max-w-[95%] sm:max-w-[85%] animate-enter-up"
                >
                  <UpdateConfirmationCard
                    changesSummary={changesSummary}
                    message={item.message}
                    status={item.status}
                    stockWarning={stockWarning}
                    oversellConflict={item.oversellConflict}
                    error={item.error}
                    timestamp={item.timestamp}
                    onConfirm={() => void handleConfirmUpdate(item.id)}
                    onRecordAnyway={() =>
                      void handleConfirmUpdate(item.id, { allowOversell: true })
                    }
                    onCancel={() => handleCancelUpdate(item.id)}
                  />
                </div>
              );
            }

            return null;
          })}

          {querying && (
            <div
              className="flex flex-col gap-2 max-w-[95%] sm:max-w-[80%] animate-enter-up"
              role="status"
            >
              <div className="assistant-card py-2.5 px-3.5 sm:py-3 sm:px-4 w-full flex items-center gap-3">
                <div
                  className="flex items-center gap-1 h-4 shrink-0"
                  aria-hidden="true"
                >
                  <span className="w-1 bg-accent rounded-full h-2.5 animate-pulse" />
                  <span className="w-1 bg-accent rounded-full h-4 animate-pulse delay-75" />
                  <span className="w-1 bg-accent rounded-full h-3 animate-pulse delay-150" />
                </div>

                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-xs font-semibold uppercase tracking-wider text-accent font-space">
                    {t("assistant.checkingStatus")}
                  </span>
                  <span className="text-xs text-muted font-inter truncate">
                    {t("assistant.checkingBusiness")}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>

        <div
          className={`shrink-0 bg-background px-3 sm:px-6 pt-2 space-y-2.5 transition-all duration-200 ${
            isInputFocused || isKeyboardOpen
              ? "pb-[max(0.75rem,env(safe-area-inset-bottom,0.75rem))]"
              : "pb-[calc(3.5rem+max(0.75rem,env(safe-area-inset-bottom,0.75rem)))] md:pb-[max(0.75rem,env(safe-area-inset-bottom,0.75rem))]"
          }`}
        >
          <div
            id="suggestion-pills"
            className="flex items-center gap-2 overflow-x-auto no-scrollbar py-0.5 sm:justify-center"
            aria-label={t("assistant.querySuggestions")}
          >
            {[
              t("assistant.suggestions.todaySales"),
              t("assistant.suggestions.weekExpenses"),
              t("assistant.suggestions.whoOwes"),
            ].map((pill) => (
              <button
                key={pill}
                type="button"
                onClick={() => void submitText(pill)}
                disabled={busy}
                className="inline-flex items-center whitespace-nowrap rounded-full border border-border bg-surface min-h-[44px] px-3.5 py-2 text-xs text-muted hover:text-foreground hover:border-accent/50 hover:bg-surface-strong transition-all shrink-0 cursor-pointer font-inter focus:outline-none focus:ring-1 focus:ring-accent disabled:cursor-not-allowed disabled:opacity-40 active:scale-95"
              >
                {pill}
              </button>
            ))}
          </div>

          {voiceTranscriptReady && hasInputText && !busy && (
            <div
              role="status"
              aria-live="polite"
              data-voice-transcript-ready="true"
              className="flex items-center justify-between gap-2 rounded-2xl border border-accent/30 bg-surface px-3 py-2 text-xs font-inter shadow-sm"
            >
              <span className="text-muted truncate">
                {t("voice.transcriptReady")}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setInputText("");
                    setVoiceTranscriptReady(false);
                    if (inputRef.current) {
                      inputRef.current.value = "";
                      inputRef.current.focus();
                    }
                  }}
                  className="rounded-full border border-border px-2.5 py-1 text-[11px] text-muted hover:border-border-strong hover:text-foreground cursor-pointer"
                >
                  {t("voice.clearTranscript")}
                </button>
                <button
                  type="button"
                  onClick={() => handleVoiceTranscript(inputText)}
                  className="rounded-full bg-accent px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90 cursor-pointer"
                >
                  {t("voice.sendTranscript")}
                </button>
              </div>
            </div>
          )}

          <form
            id="chat-form"
            onSubmit={handleChatSubmit}
            className="flex items-center gap-1.5 sm:gap-2 rounded-full border border-border bg-surface transition-all duration-200"
          >
            <input
              id="chat-input"
              ref={inputRef}
              type="text"
              value={inputText}
              onChange={(e) => {
                const next = e.target.value;
                setInputText(next);
                if (!next.trim()) {
                  setVoiceTranscriptReady(false);
                }
              }}
              onFocus={() => setIsInputFocused(true)}
              onBlur={() => setIsInputFocused(false)}
              placeholder={t("assistant.inputPlaceholder")}
              disabled={busy}
              className="flex-1 min-w-0 bg-transparent text-base text-foreground placeholder-faint font-inter disabled:opacity-60 pl-2 sm:pl-3 py-2"
              autoComplete="off"
            />

            <div
              className="relative flex h-10 w-10 shrink-0 items-center justify-center"
              aria-label={t("voice.controlLabel")}
            >
              <AssistantVoiceControl
                ref={voiceControlRef}
                onTranscript={handleVoiceTranscript}
                onTranscriptDraft={handleVoiceTranscriptDraft}
                onFallbackError={focusTextInput}
                onListeningChange={setIsListening}
                disabled={busy}
              />
            </div>

            <button
              id="send-button"
              type="submit"
              disabled={!hasInputText || busy}
              aria-label={
                querying ? t("assistant.checkingBusiness") : t("assistant.sendMessage")
              }
              className={`flex shrink-0 items-center justify-center rounded-full min-w-[44px] min-h-[44px] size-11 transition-all duration-200 active:scale-95 ${
                hasInputText && !busy
                  ? "bg-accent text-white shadow-[0_0_14px_rgba(254,105,4,0.45)] hover:opacity-90 cursor-pointer"
                  : "bg-surface-strong text-faint cursor-not-allowed opacity-60"
              }`}
            >
              <svg
                className="w-4 h-4 translate-x-0.5"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2.2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M6 12L3.269 3.126A59.768 59.768 0 0121.485 12 59.77 59.77 0 013.27 20.876L5.999 12zm0 0h7.5"
                />
              </svg>
            </button>
          </form>
        </div>
      </div>

      <AuthenticatedBottomNav
        hidden={isInputFocused || isKeyboardOpen}
      />

      {isManualModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="manual-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeManual();
          }}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 p-0 sm:p-4 backdrop-blur-sm animate-enter-up"
        >
          <div className="max-h-[85vh] sm:max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-2xl sm:rounded-2xl border border-border bg-surface p-4 sm:p-6 shadow-2xl pb-[max(1.5rem,env(safe-area-inset-bottom,1.5rem))]">
            <div className="flex items-center justify-between border-b border-border pb-3 mb-4">
              <div>
                <span className="text-xs font-semibold uppercase tracking-wider text-accent">
                  {t("manualModal.badge")}
                </span>
                <h3
                  id="manual-title"
                  className="font-space text-lg font-bold text-foreground mt-0.5"
                >
                  {t("manualModal.title")}
                </h3>
              </div>

              <button
                type="button"
                onClick={closeManual}
                disabled={manualSubmitting}
                className="inline-flex min-w-[44px] min-h-[44px] size-11 items-center justify-center rounded-full text-muted hover:text-foreground hover:bg-surface-strong transition-colors cursor-pointer active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                aria-label={t("manualModal.close")}
              >
                <svg
                  className="w-5 h-5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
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

            {pendingEvent ? (
              <div className="space-y-4 font-inter text-sm">
                <p className="text-sm text-muted">
                  {t("manualModal.reviewIntro")}
                </p>

                <div
                  className={`rounded-xl border border-border bg-surface-subtle px-3.5 py-2.5 text-foreground ${
                    duplicateSkipped ? "opacity-75" : ""
                  }`}
                >
                  {pendingEvent.summary}

                  {(() => {
                    const isSalePurchaseReturn =
                      pendingEvent.request.event_type === "sale" ||
                      pendingEvent.request.event_type === "purchase" ||
                      pendingEvent.request.event_type === "sale_return";
                    const fxLine = !isSalePurchaseReturn
                      ? formatForeignCurrencySummary(pendingEvent.request.data, t)
                      : null;
                    return fxLine ? (
                      <p className="mt-1 text-xs text-muted">
                        {fxLine}
                      </p>
                    ) : null;
                  })()}

                  {(() => {
                    const creditLine =
                      pendingEvent.request.event_type === "sale"
                        ? formatSalePaymentSummary(pendingEvent.request.data, t)
                        : null;
                    return creditLine ? (
                      <p className="mt-1.5 text-xs font-medium text-warning">
                        {creditLine}
                      </p>
                    ) : null;
                  })()}

                  {(() => {
                    const paymentNote =
                      pendingEvent.request.event_type === "debt_payment"
                        ? extractDebtPaymentNote(pendingEvent.request.data)
                        : null;
                    return paymentNote ? (
                      <p className="mt-1 text-xs text-muted">
                        {t("records.details.note", { value: paymentNote })}
                      </p>
                    ) : null;
                  })()}

                  {!pendingEvent.isQuestion ? (
                    <p className="mt-2 text-sm text-muted">
                      {t("manualModal.recordPrompt")}
                    </p>
                  ) : null}

                  {(() => {
                    const pendingDate = extractExplicitDate(pendingEvent.request.data);
                    return pendingDate ? (
                      <span className="mt-1 block text-xs text-muted">
                        {t("manualModal.dateLabel", { date: pendingDate })}
                      </span>
                    ) : null;
                  })()}
                </div>

                {(() => {
                  const stockWarning =
                    !oversellConflict && !duplicateSkipped
                      ? checkSaleOversellWarning({
                          eventType: pendingEvent.request.event_type,
                          data: pendingEvent.request.data,
                          knownStock,
                        })
                      : null;
                  return stockWarning ? (
                    <div
                      className="rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-xs sm:text-sm text-foreground space-y-0.5"
                      role="status"
                    >
                      <div className="font-semibold text-warning uppercase tracking-wider text-[10px]">
                        {t("stockGuard.warningBadge")}
                      </div>
                      <p>{formatInsufficientStockMessage(stockWarning, t)}</p>
                    </div>
                  ) : null;
                })()}

                {duplicateWarning && !duplicateSkipped ? (
                  <div
                    className="rounded-xl border border-warning/50 bg-warning/15 px-3.5 py-2.5 text-xs sm:text-sm text-foreground space-y-1"
                    role="alert"
                  >
                    <div className="font-semibold text-warning uppercase tracking-wider text-[10px]">
                      {t("duplicateGuard.warningBadge")}
                    </div>
                    <p>
                      {formatDuplicateWarningMessage(
                        pendingEvent.request.event_type,
                        duplicateWarning.minutesAgo,
                        t,
                      )}
                    </p>
                  </div>
                ) : null}

                {duplicateSkipped ? (
                  <div
                    className="rounded-xl border border-border bg-surface-subtle px-3.5 py-2.5 text-xs sm:text-sm text-muted space-y-1"
                    role="status"
                  >
                    <span className="inline-flex items-center rounded-full border border-border bg-surface-strong px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted">
                      {t("duplicateGuard.skippedBadge")}
                    </span>
                    <p>{t("duplicateGuard.skippedNote")}</p>
                  </div>
                ) : null}

                {manualSubmitting ? (
                  <div
                    className="flex items-center gap-2.5 rounded-xl border border-border bg-surface-subtle px-3.5 py-2.5 text-sm text-muted"
                    role="status"
                    aria-live="polite"
                  >
                    <span
                      className="inline-block size-3.5 shrink-0 animate-spin rounded-full border-2 border-accent border-t-transparent"
                      aria-hidden="true"
                    />
                    <span>{t("assistant.sendingRecord")}</span>
                  </div>
                ) : null}

                {oversellConflict ? (
                  <p
                    className="rounded-xl border border-warning/50 bg-warning/15 px-3.5 py-2.5 text-sm text-foreground"
                    role="alert"
                  >
                    {formatInsufficientStockMessage(oversellConflict, t)}
                  </p>
                ) : formError ? (
                  <p
                    className="rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2 text-sm text-foreground"
                    role="alert"
                  >
                    {formError}
                  </p>
                ) : null}

                <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5 sm:gap-3 pt-3 border-t border-border">
                  {duplicateSkipped ? (
                    <button
                      type="button"
                      onClick={closeManual}
                      className="w-full sm:w-auto inline-flex items-center justify-center rounded-full border border-border px-5 py-2.5 min-h-[44px] text-xs font-medium text-foreground hover:border-border-strong transition-colors active:scale-95 cursor-pointer"
                    >
                      {t("common.close")}
                    </button>
                  ) : duplicateWarning ? (
                    <>
                      <button
                        type="button"
                        onClick={handleSkipDuplicate}
                        disabled={manualSubmitting}
                        className="w-full sm:w-auto inline-flex items-center justify-center rounded-full border border-border px-5 py-2.5 min-h-[44px] text-xs font-medium text-muted hover:text-foreground transition-colors disabled:opacity-50 disabled:cursor-not-allowed active:scale-95 cursor-pointer"
                      >
                        {t("duplicateGuard.dontSave")}
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          void confirmManualEvent({ skipDuplicateCheck: true })
                        }
                        disabled={manualSubmitting}
                        aria-busy={manualSubmitting}
                        className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-full bg-warning hover:opacity-90 border border-border px-6 py-2.5 min-h-[44px] text-xs font-semibold text-white transition-colors disabled:opacity-60 disabled:cursor-not-allowed active:scale-95 cursor-pointer shadow-sm"
                      >
                        {manualSubmitting ? (
                          <>
                            <span
                              className="inline-block size-3.5 shrink-0 animate-spin rounded-full border-2 border-white border-t-transparent"
                              aria-hidden="true"
                            />
                            <span>{t("manualModal.recordingInProgress")}</span>
                          </>
                        ) : (
                          t("duplicateGuard.saveAgain")
                        )}
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          if (oversellConflict || pendingEvent.source === "text") {
                            closeManual();
                          } else {
                            setPendingEvent(null);
                            setFormError(null);
                            setOversellConflict(null);
                            setDuplicateWarning(null);
                            setDuplicateBypassed(false);
                            setDuplicateSkipped(false);
                          }
                        }}
                        disabled={manualSubmitting}
                        className="w-full sm:w-auto inline-flex items-center justify-center rounded-full border border-border px-5 py-2.5 min-h-[44px] text-xs font-medium text-muted hover:text-foreground transition-colors disabled:opacity-50 disabled:cursor-not-allowed active:scale-95 cursor-pointer"
                      >
                        {oversellConflict || pendingEvent.source === "text"
                          ? t("manualModal.cancel")
                          : t("manualModal.edit")}
                      </button>

                      {oversellConflict ? (
                        <button
                          type="button"
                          onClick={() =>
                            void confirmManualEvent({ allowOversell: true })
                          }
                          disabled={manualSubmitting}
                          aria-busy={manualSubmitting}
                          className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-full bg-warning hover:opacity-90 border border-border px-6 py-2.5 min-h-[44px] text-xs font-semibold text-white transition-colors disabled:opacity-60 disabled:cursor-not-allowed active:scale-95 cursor-pointer shadow-sm"
                        >
                          {manualSubmitting ? (
                            <>
                              <span
                                className="inline-block size-3.5 shrink-0 animate-spin rounded-full border-2 border-white border-t-transparent"
                                aria-hidden="true"
                              />
                              <span>{t("manualModal.recordingInProgress")}</span>
                            </>
                          ) : (
                            t("stockGuard.recordAnyway")
                          )}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void confirmManualEvent()}
                          disabled={manualSubmitting}
                          aria-busy={manualSubmitting}
                          className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-full bg-accent hover:opacity-90 border border-border px-6 py-2.5 min-h-[44px] text-xs font-semibold text-white transition-colors disabled:opacity-60 disabled:cursor-not-allowed active:scale-95 cursor-pointer shadow-sm"
                        >
                          {manualSubmitting ? (
                            <>
                              <span
                                className="inline-block size-3.5 shrink-0 animate-spin rounded-full border-2 border-white border-t-transparent"
                                aria-hidden="true"
                              />
                              <span>{t("manualModal.recordingInProgress")}</span>
                            </>
                          ) : formError ? (
                            t("manualModal.retryRecord")
                          ) : (
                            t("manualModal.confirmRecord")
                          )}
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            ) : (
              <form
                onSubmit={handleReview}
                className="space-y-4 font-inter text-sm"
              >
                <div>
                  <label
                    className="block text-xs text-muted mb-1.5"
                    htmlFor="manual-event-type"
                  >
                    {t("manualModal.eventType")}
                  </label>

                  <select
                    id="manual-event-type"
                    value={manualEventType}
                    onChange={(e) => {
                      setManualEventType(e.target.value as EventType);
                      setFormError(null);
                    }}
                    className="w-full min-h-[44px] rounded-xl border border-border bg-surface-subtle px-3.5 py-2.5 text-base sm:text-sm text-foreground outline-none focus:border-accent"
                  >
                    <option value="sale">{t("manualModal.types.sale")}</option>
                    <option value="sale_return">
                      {t("manualModal.types.sale_return")}
                    </option>
                    <option value="expense">{t("manualModal.types.expense")}</option>
                    <option value="purchase">{t("manualModal.types.purchase")}</option>
                    <option value="inventory_adjustment">
                      {t("manualModal.types.inventory_adjustment")}
                    </option>
                    <option value="customer_debt">
                      {t("manualModal.types.customer_debt")}
                    </option>
                    <option value="debt_payment">
                      {t("manualModal.types.debt_payment")}
                    </option>
                  </select>
                </div>

                {manualEventType === "expense" ? (
                  <>
                    <div>
                      <label
                        className="block text-xs text-muted mb-1.5"
                        htmlFor="manual-desc"
                      >
                        {t("manualModal.description")}
                      </label>

                      <input
                        id="manual-desc"
                        type="text"
                        value={manualDescription}
                        onChange={(e) =>
                          setManualDescription(e.target.value)
                        }
                        placeholder={t("manualModal.descriptionPlaceholder")}
                        className={INPUT_CLASS}
                      />
                    </div>

                    <div>
                      <label
                        className="block text-xs text-muted mb-1.5"
                        htmlFor="manual-category"
                      >
                        {t("manualModal.category")}
                      </label>

                      <input
                        id="manual-category"
                        type="text"
                        value={manualCategory}
                        onChange={(e) =>
                          setManualCategory(e.target.value)
                        }
                        className={INPUT_CLASS}
                      />
                    </div>
                  </>
                ) : null}

                {manualEventType === "sale" ||
                manualEventType === "sale_return" ||
                manualEventType === "purchase" ||
                manualEventType === "inventory_adjustment" ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label
                        className="block text-xs text-muted mb-1.5"
                        htmlFor="manual-item"
                      >
                        {t("manualModal.item")}
                      </label>

                      <input
                        id="manual-item"
                        type="text"
                        value={manualItem}
                        onChange={(e) => setManualItem(e.target.value)}
                        placeholder={t("manualModal.itemPlaceholder")}
                        className={INPUT_CLASS}
                      />
                    </div>

                    <div>
                      <label
                        className="block text-xs text-muted mb-1.5"
                        htmlFor="manual-quantity"
                      >
                        {t("manualModal.quantity")}
                      </label>

                      <input
                        id="manual-quantity"
                        type="number"
                        step="any"
                        value={manualQuantity}
                        onChange={(e) =>
                          setManualQuantity(e.target.value)
                        }
                        placeholder={
                          manualEventType === "inventory_adjustment"
                            ? t("manualModal.quantityPlaceholderAdj")
                            : t("manualModal.quantityPlaceholderSale")
                        }
                        className={INPUT_CLASS}
                      />
                    </div>
                  </div>
                ) : null}

                {manualEventType !== "inventory_adjustment" ? (
                  <div>
                    <label
                      className="block text-xs text-muted mb-1.5"
                      htmlFor="manual-amount"
                    >
                      {t("manualModal.amount")}
                    </label>

                    <input
                      id="manual-amount"
                      type="number"
                      step="any"
                      value={manualAmount}
                      onChange={(e) =>
                        setManualAmount(e.target.value)
                      }
                      placeholder={t("manualModal.amountPlaceholder")}
                      className={INPUT_CLASS}
                    />
                  </div>
                ) : null}

                {manualEventType === "sale" ? (
                  <div>
                    <label
                      className="block text-xs text-muted mb-1.5"
                      htmlFor="manual-paid-amount"
                    >
                      {t("manualModal.paidAmount")}
                    </label>

                    <input
                      id="manual-paid-amount"
                      type="number"
                      step="any"
                      min="0"
                      value={manualPaidAmount}
                      onChange={(e) => setManualPaidAmount(e.target.value)}
                      placeholder={t("manualModal.paidAmountPlaceholder")}
                      className={INPUT_CLASS}
                    />
                    {(() => {
                      const breakdown = extractSalePaymentBreakdown({
                        amount: manualAmount,
                        paid_amount: manualPaidAmount,
                        currency: "ETB",
                      });
                      return breakdown && breakdown.isCredit ? (
                        <p className="mt-1 text-xs text-warning">
                          {t("manualModal.paidAmountHint", {
                            owed: formatAmount(breakdown.owedAmount, "ETB"),
                          })}
                        </p>
                      ) : null;
                    })()}
                  </div>
                ) : null}

                {manualEventType === "sale" ||
                manualEventType === "sale_return" ||
                manualEventType === "customer_debt" ||
                manualEventType === "debt_payment" ? (
                  <div>
                    <label
                      className="block text-xs text-muted mb-1.5"
                      htmlFor="manual-customer"
                    >
                      {(() => {
                        if (manualEventType === "sale_return") {
                          return t("manualModal.customerOptional");
                        }
                        if (manualEventType !== "sale") {
                          return t("manualModal.customer");
                        }
                        const breakdown = extractSalePaymentBreakdown({
                          amount: manualAmount,
                          paid_amount: manualPaidAmount,
                          currency: "ETB",
                        });
                        return breakdown && breakdown.isCredit
                          ? t("manualModal.customerRequiredForCredit")
                          : t("manualModal.customerOptional");
                      })()}
                    </label>

                    <input
                      id="manual-customer"
                      type="text"
                      value={manualCustomer}
                      onChange={(e) =>
                        setManualCustomer(e.target.value)
                      }
                      placeholder={t("manualModal.customerPlaceholder")}
                      className={INPUT_CLASS}
                    />
                  </div>
                ) : null}

                {manualEventType === "debt_payment" ? (
                  <div>
                    <label
                      className="block text-xs text-muted mb-1.5"
                      htmlFor="manual-note"
                    >
                      {t("manualModal.noteOptional")}
                    </label>

                    <input
                      id="manual-note"
                      type="text"
                      value={manualNote}
                      onChange={(e) => setManualNote(e.target.value)}
                      placeholder={t("manualModal.notePlaceholder")}
                      className={INPUT_CLASS}
                    />
                  </div>
                ) : null}

                {manualEventType === "purchase" ? (
                  <div>
                    <label
                      className="block text-xs text-muted mb-1.5"
                      htmlFor="manual-supplier"
                    >
                      {t("manualModal.supplier")}
                    </label>

                    <input
                      id="manual-supplier"
                      type="text"
                      value={manualSupplier}
                      onChange={(e) =>
                        setManualSupplier(e.target.value)
                      }
                      className={INPUT_CLASS}
                    />
                  </div>
                ) : null}

                {manualEventType === "inventory_adjustment" ? (
                  <div>
                    <label
                      className="block text-xs text-muted mb-1.5"
                      htmlFor="manual-reason"
                    >
                      {t("manualModal.reason")}
                    </label>

                    <input
                      id="manual-reason"
                      type="text"
                      value={manualReason}
                      onChange={(e) =>
                        setManualReason(e.target.value)
                      }
                      placeholder={t("manualModal.reasonPlaceholder")}
                      className={INPUT_CLASS}
                    />
                  </div>
                ) : null}

                {manualEventType === "customer_debt" ? (
                  <div>
                    <label
                      className="block text-xs text-muted mb-1.5"
                      htmlFor="manual-direction"
                    >
                      {t("manualModal.debtDirection")}
                    </label>

                    <select
                      id="manual-direction"
                      value={manualDirection}
                      onChange={(e) =>
                        setManualDirection(e.target.value)
                      }
                      className="w-full min-h-[44px] rounded-xl border border-border bg-surface-subtle px-3.5 py-2.5 text-base sm:text-sm text-foreground outline-none focus:border-accent"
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
                    htmlFor="manual-date"
                  >
                    {t("manualModal.date")}
                  </label>

                  <input
                    id="manual-date"
                    type="date"
                    value={manualDate}
                    onChange={(e) => setManualDate(e.target.value)}
                    className={INPUT_CLASS}
                  />
                </div>

                {formError ? (
                  <p
                    className="rounded-xl border border-border bg-surface-subtle px-3.5 py-2 text-sm text-foreground"
                    role="alert"
                  >
                    {formError}
                  </p>
                ) : null}

                <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5 sm:gap-3 pt-3 border-t border-border">
                  <button
                    type="button"
                    onClick={closeManual}
                    className="w-full sm:w-auto inline-flex items-center justify-center rounded-full border border-border px-5 py-2.5 min-h-[44px] text-xs font-medium text-muted hover:text-foreground transition-colors active:scale-95 cursor-pointer"
                  >
                    {t("manualModal.cancel")}
                  </button>

                  <button
                    type="submit"
                    className="w-full sm:w-auto inline-flex items-center justify-center rounded-full bg-accent hover:opacity-90 border border-border px-6 py-2.5 min-h-[44px] text-xs font-semibold text-white transition-colors active:scale-95 cursor-pointer shadow-sm"
                  >
                    {t("manualModal.review")}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}