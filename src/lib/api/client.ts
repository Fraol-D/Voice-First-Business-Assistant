import { getAiEngineUrl, getApiBaseUrl } from "@/lib/config";
import { createClient } from "@/lib/supabase/client";
import type { SupabaseClient } from "@supabase/supabase-js";
import { EVENT_TYPES } from "@/lib/api/types";
import type {
  ApiFailure,
  ApiResult,
  BulkDeleteEventsRequest,
  BulkDeleteEventsResponse,
  ClarificationReplyKind,
  CreateEventRequest,
  CreateEventSuccess,
  DashboardResponse,
  DeleteEventSuccess,
  EventFieldChange,
  EventRecord,
  EventType,
  GetEventSuccess,
  HealthSuccess,
  InsufficientStockDetails,
  InsufficientStockFailure,
  InterpretContext,
  InterpretationResult,
  ListEventsFilters,
  ListEventsSuccess,
  QueryRequest,
  QuerySuccess,
  RecentEventContext,
  UpdateEventSuccess,
} from "@/lib/api/types";
import { buildEventsQueryString } from "@/lib/records/query";
import {
  DEFAULT_BUSY_MESSAGE,
  parseRetryAfterSeconds,
} from "@/lib/assistant/busy";

/**
 * Retrieves the current Supabase session JWT in the browser and formats
 * the Authorization header. Prepared for authenticated requests to FastAPI.
 */
export async function getAuthHeaders(
  client?: SupabaseClient,
): Promise<Record<string, string>> {
  if (typeof window === "undefined" && !client) {
    return {};
  }
  try {
    const supabase = client ?? createClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();
    const token = session?.access_token?.trim();
    if (token && token !== "undefined" && token !== "null") {
      return { Authorization: `Bearer ${token}` };
    }
  } catch {
    // Graceful fallback when unconfigured or client unavailable
  }
  return {};
}

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const CREATE_EVENT_TIMEOUT_MS = 30_000;
export const HEALTH_CHECK_TIMEOUT_MS = 10_000;

const CONNECTIVITY_MESSAGE =
  "Unable to connect to the business service. Please try again.";
const TIMEOUT_MESSAGE = "The request timed out. Please try again.";
const CREATE_EVENT_TIMEOUT_MESSAGE =
  "Saving timed out while waiting for the business service. Please try again.";
const IDEMPOTENCY_CONFLICT_MESSAGE =
  "This event conflicts with a previously submitted record using the same request key. Please cancel and re-enter the transaction.";

const MAX_KNOWN_ITEMS = 200;
const MAX_RECENT_ITEMS = 20;

export function generateIdempotencyKey(): string {
  if (
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.randomUUID === "function"
  ) {
    return globalThis.crypto.randomUUID();
  }
  if (
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.getRandomValues === "function"
  ) {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  const segment = () =>
    Math.floor(Math.random() * 0x1_0000_0000)
      .toString(16)
      .padStart(8, "0");
  return `idem-${Date.now().toString(16)}-${segment()}-${segment()}`;
}

function dedupeStrings(
  items: readonly string[] | undefined,
  max: number,
): string[] {
  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of items) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
    if (result.length >= max) break;
  }
  return result;
}

function sanitizeRecentEvent(
  raw: RecentEventContext | null | undefined,
): RecentEventContext | undefined {
  if (!raw || typeof raw !== "object") {
    return undefined;
  }
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const eventType =
    typeof raw.event_type === "string" ? raw.event_type.trim() : "";
  if (!id || !(EVENT_TYPES as readonly string[]).includes(eventType)) {
    return undefined;
  }

  const out: RecentEventContext = {
    id,
    event_type: eventType as EventType,
  };

  if (typeof raw.item === "string" && raw.item.trim()) {
    out.item = raw.item.trim();
  }
  if (typeof raw.quantity === "number" && Number.isFinite(raw.quantity)) {
    out.quantity = raw.quantity;
  }
  if (typeof raw.amount === "number" && Number.isFinite(raw.amount)) {
    out.amount = raw.amount;
  }
  if (typeof raw.unit_price === "number" && Number.isFinite(raw.unit_price)) {
    out.unit_price = raw.unit_price;
  }
  if (typeof raw.currency === "string" && raw.currency.trim()) {
    out.currency = raw.currency.trim().toUpperCase();
  }
  if (typeof raw.customer === "string" && raw.customer.trim()) {
    out.customer = raw.customer.trim();
  }
  if (typeof raw.paid_amount === "number" && Number.isFinite(raw.paid_amount)) {
    out.paid_amount = raw.paid_amount;
  }
  if (typeof raw.date === "string" && raw.date.trim()) {
    out.date = raw.date.trim();
  }

  return out;
}

function sanitizeInterpretContext(
  context: InterpretContext | null | undefined,
): InterpretContext | undefined {
  if (!context || typeof context !== "object") {
    return undefined;
  }
  const out: InterpretContext = {};
  if (typeof context.original_text === "string" && context.original_text.trim()) {
    out.original_text = context.original_text;
  }
  if (context.previous_result) {
    out.previous_result = context.previous_result;
  }
  const known = dedupeStrings(context.known_items, MAX_KNOWN_ITEMS);
  if (known.length > 0) {
    out.known_items = known;
  }
  if (
    typeof context.known_items_total === "number" &&
    Number.isFinite(context.known_items_total) &&
    context.known_items_total >= 0
  ) {
    out.known_items_total = Math.trunc(context.known_items_total);
  }
  const recent = dedupeStrings(context.recent_items, MAX_RECENT_ITEMS);
  if (recent.length > 0) {
    out.recent_items = recent;
  }
  const recentEvent = sanitizeRecentEvent(context.recent_event);
  if (recentEvent) {
    out.recent_event = recentEvent;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

const CONFIG_MESSAGE =
  "Backend URL is not configured. Set NEXT_PUBLIC_API_URL and restart the app.";
const AI_CONFIG_MESSAGE =
  "AI engine URL is not configured. Set NEXT_PUBLIC_AI_ENGINE_URL and restart the app.";

const AUTH_REQUIRED_MESSAGE =
  "Authentication required. Please sign in to continue.";
const RECORD_NOT_FOUND_MESSAGE = "Record not found.";

type ErrorPayload = {
  success?: boolean;
  status?: string;
  code?: string;
  message?: string;
  question?: string;
  detail?: unknown;
  details?: unknown;
  missing_fields?: unknown;
  options?: unknown;
  reply_kind?: unknown;
  retry_after_seconds?: unknown;
  error?:
    | string
    | {
        code?: string;
        message?: string;
        details?: unknown;
      };
};

function parseReplyKind(value: unknown): ClarificationReplyKind | undefined {
  if (value === "info" || value === "busy") {
    return value;
  }
  return undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const fields = value.filter(
    (item): item is string => typeof item === "string",
  );
  return fields.length > 0 ? fields : undefined;
}

function isEventData(
  value: unknown,
): value is Record<string, string | number | null> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  return Object.values(value).every(
    (item) =>
      item === null ||
      typeof item === "string" ||
      (typeof item === "number" && Number.isFinite(item)),
  );
}

function isChangeScalar(value: unknown): value is string | number | null {
  return (
    value === null ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function isEventChangesMap(
  value: unknown,
): value is Record<string, EventFieldChange> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  return Object.values(value).every((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return false;
    }
    const rec = entry as Record<string, unknown>;
    const validFrom = rec.from === undefined || isChangeScalar(rec.from);
    const validTo = rec.to === undefined || isChangeScalar(rec.to);
    return validFrom && validTo && ("from" in rec || "to" in rec);
  });
}

function sanitizeEventChanges(
  raw: Record<string, EventFieldChange>,
): Record<string, EventFieldChange> {
  const out: Record<string, EventFieldChange> = {};
  for (const [key, entry] of Object.entries(raw)) {
    out[key] = {
      from: entry.from === undefined ? null : entry.from,
      to: entry.to === undefined ? null : entry.to,
    };
  }
  return out;
}

function isInterpretationResult(value: unknown): value is InterpretationResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const payload = value as Record<string, unknown>;
  if (payload.type === "create_event") {
    return (
      typeof payload.event_type === "string" &&
      (EVENT_TYPES as readonly string[]).includes(payload.event_type) &&
      isEventData(payload.data)
    );
  }
  if (payload.type === "update_event") {
    const validMessage =
      payload.message === undefined ||
      payload.message === null ||
      typeof payload.message === "string";
    return (
      typeof payload.event_id === "string" &&
      payload.event_id.trim().length > 0 &&
      typeof payload.event_type === "string" &&
      (EVENT_TYPES as readonly string[]).includes(payload.event_type) &&
      isEventData(payload.data) &&
      isEventChangesMap(payload.changes) &&
      validMessage
    );
  }
  if (payload.type === "bulk_delete") {
    const validEventTypes =
      payload.event_types === undefined ||
      payload.event_types === null ||
      (Array.isArray(payload.event_types) &&
        payload.event_types.every(
          (entry) =>
            typeof entry === "string" &&
            (EVENT_TYPES as readonly string[]).includes(entry),
        ));
    return (
      typeof payload.scope === "string" &&
      payload.scope.trim().length > 0 &&
      typeof payload.confirmed === "boolean" &&
      validEventTypes
    );
  }
  if (payload.type === "query") {
    return typeof payload.query === "string" && payload.query.trim().length > 0;
  }
  if (payload.type === "clarification") {
    const validOptions =
      payload.options === undefined ||
      payload.options === null ||
      (Array.isArray(payload.options) &&
        payload.options.every((option) => typeof option === "string"));
    return (
      typeof payload.question === "string" &&
      payload.question.trim().length > 0 &&
      Array.isArray(payload.missing_fields) &&
      payload.missing_fields.every((field) => typeof field === "string") &&
      validOptions
    );
  }
  return false;
}

function extractDetailText(detail: unknown): string | undefined {
  if (typeof detail === "string" && detail.trim()) {
    return detail.trim();
  }
  if (Array.isArray(detail)) {
    const messages = detail
      .map((entry) => {
        if (typeof entry === "string" && entry.trim()) return entry.trim();
        if (
          entry &&
          typeof entry === "object" &&
          typeof (entry as { msg?: unknown }).msg === "string"
        ) {
          return (entry as { msg: string }).msg.trim();
        }
        return "";
      })
      .filter(Boolean);
    if (messages.length > 0) {
      return messages.join("; ");
    }
  }
  return undefined;
}

function isEventRecordObject(value: unknown): value is EventRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    record.id.trim().length > 0 &&
    typeof record.event_type === "string" &&
    record.event_type.trim().length > 0 &&
    Boolean(
      record.data &&
        typeof record.data === "object" &&
        !Array.isArray(record.data),
    )
  );
}

function parseInsufficientStockDetails(
  raw: unknown,
): InsufficientStockDetails | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const rec = raw as Record<string, unknown>;
  const item = typeof rec.item === "string" ? rec.item.trim() : "";
  const available =
    typeof rec.available === "number" && Number.isFinite(rec.available)
      ? rec.available
      : null;
  const requested =
    typeof rec.requested === "number" && Number.isFinite(rec.requested)
      ? rec.requested
      : null;
  if (!item || available === null || requested === null) {
    return undefined;
  }
  const unit =
    typeof rec.unit === "string" && rec.unit.trim() ? rec.unit.trim() : null;
  return {
    item,
    available,
    requested,
    unit,
  };
}

export function isInsufficientStockFailure(
  result: ApiResult<unknown> | ApiFailure | null | undefined,
): result is InsufficientStockFailure {
  return Boolean(
    result &&
      !result.ok &&
      result.status === 409 &&
      result.code === "INSUFFICIENT_STOCK" &&
      result.details &&
      typeof result.details.item === "string" &&
      typeof result.details.available === "number" &&
      typeof result.details.requested === "number",
  );
}

function failureFromPayload(
  payload: ErrorPayload | null,
  httpStatus: number,
  options?: { notFoundMessage?: string; retryAfterHeader?: string | null },
): ApiFailure {
  const missing = asStringArray(payload?.missing_fields);
  const replyOptions = asStringArray(payload?.options);
  const replyKind = parseReplyKind(payload?.reply_kind);
  const retryAfterSeconds = parseRetryAfterSeconds(
    payload?.retry_after_seconds,
    options?.retryAfterHeader,
  );
  const errorObj =
    payload?.error && typeof payload.error === "object"
      ? payload.error
      : undefined;
  const errorStr =
    typeof payload?.error === "string" ? payload.error.trim() : undefined;
  const detailObj =
    payload?.detail &&
    typeof payload.detail === "object" &&
    !Array.isArray(payload.detail)
      ? (payload.detail as Record<string, unknown>)
      : undefined;
  const detailNestedError =
    detailObj?.error &&
    typeof detailObj.error === "object" &&
    !Array.isArray(detailObj.error)
      ? (detailObj.error as Record<string, unknown>)
      : undefined;
  const code =
    errorObj?.code ??
    errorStr ??
    (typeof payload?.code === "string" ? payload.code.trim() : undefined) ??
    (typeof detailNestedError?.code === "string"
      ? detailNestedError.code.trim()
      : undefined) ??
    (typeof detailObj?.code === "string" ? detailObj.code.trim() : undefined) ??
    (httpStatus === 401
      ? "UNAUTHORIZED"
      : httpStatus === 404
        ? "NOT_FOUND"
        : httpStatus === 409
          ? "IDEMPOTENCY_CONFLICT"
          : undefined);
  const isClarification =
    httpStatus !== 409 &&
    (payload?.status === "needs_clarification" ||
      code === "NEEDS_CLARIFICATION" ||
      Boolean(missing?.length));

  const stockDetails =
    code === "INSUFFICIENT_STOCK"
      ? parseInsufficientStockDetails(
          errorObj?.details ??
            payload?.details ??
            detailNestedError?.details ??
            detailObj?.details,
        )
      : undefined;

  const detailText =
    extractDetailText(payload?.detail) ??
    (typeof detailNestedError?.message === "string" &&
    detailNestedError.message.trim()
      ? detailNestedError.message.trim()
      : typeof detailObj?.message === "string" && detailObj.message.trim()
        ? detailObj.message.trim()
        : undefined);
  const rawMessage = payload?.message || errorObj?.message || detailText;
  const isGenericNotFound =
    httpStatus === 404 &&
    typeof rawMessage === "string" &&
    rawMessage.trim().toLowerCase() === "not found";

  const stockFallbackMessage = stockDetails
    ? `Only ${stockDetails.available} ${stockDetails.item} in stock, but this sale is for ${stockDetails.requested}.`
    : undefined;

  const message =
    (isGenericNotFound && options?.notFoundMessage
      ? options.notFoundMessage
      : rawMessage) ||
    stockFallbackMessage ||
    (httpStatus === 404
      ? options?.notFoundMessage ??
        "Requested API endpoint was not found (404)."
      : httpStatus === 409
        ? IDEMPOTENCY_CONFLICT_MESSAGE
        : "The business service could not complete this request.");

  return {
    ok: false,
    kind: isClarification ? "clarification" : "error",
    message,
    code,
    missing_fields: missing,
    ...(replyOptions ? { options: replyOptions } : {}),
    ...(replyKind ? { reply_kind: replyKind } : {}),
    ...(retryAfterSeconds !== undefined
      ? { retry_after_seconds: retryAfterSeconds }
      : {}),
    ...(stockDetails ? { details: stockDetails } : {}),
    status: httpStatus,
  };
}

async function readJson(response: Response): Promise<unknown | null> {
  const text = await response.text();
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export interface RequestConfig extends Omit<RequestInit, "body"> {
  path: string;
  body?: BodyInit | null;
  requiresAuth?: boolean;
  timeoutMs?: number;
}

interface RequestOptions {
  requiresAuth?: boolean;
  timeoutMs?: number;
}

function extractHeader(
  headers: HeadersInit | undefined,
  name: string,
): string | null {
  if (!headers) return null;
  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    return headers.get(name);
  }
  if (Array.isArray(headers)) {
    const entry = headers.find(
      ([k]) => k.toLowerCase() === name.toLowerCase(),
    );
    return entry ? entry[1] : null;
  }
  const rec = headers as Record<string, string>;
  for (const k of Object.keys(rec)) {
    if (k.toLowerCase() === name.toLowerCase()) {
      return rec[k];
    }
  }
  return null;
}

export async function request<T = unknown>(
  config: RequestConfig,
): Promise<{ response: Response; body: T | null } | ApiFailure>;
export async function request<T = unknown>(
  path: string,
  init?: RequestInit,
  options?: RequestOptions,
): Promise<{ response: Response; body: T | null } | ApiFailure>;
export async function request<T = unknown>(
  pathOrConfig: string | RequestConfig,
  maybeInit?: RequestInit,
  maybeOptions?: RequestOptions,
): Promise<{ response: Response; body: T | null } | ApiFailure> {
  const isConfigObj = typeof pathOrConfig !== "string";
  const rawPath = isConfigObj ? pathOrConfig.path : pathOrConfig;
  const options: RequestOptions = isConfigObj
    ? {
        requiresAuth: pathOrConfig.requiresAuth,
        timeoutMs: pathOrConfig.timeoutMs,
      }
    : (maybeOptions ?? {});
  const init: RequestInit = isConfigObj
    ? {
        method: pathOrConfig.method,
        headers: pathOrConfig.headers,
        body: pathOrConfig.body,
        cache: pathOrConfig.cache,
        credentials: pathOrConfig.credentials,
        mode: pathOrConfig.mode,
        redirect: pathOrConfig.redirect,
        referrer: pathOrConfig.referrer,
        referrerPolicy: pathOrConfig.referrerPolicy,
        signal: pathOrConfig.signal,
      }
    : (maybeInit ?? {});

  const baseUrl = getApiBaseUrl();
  if (!baseUrl) {
    return { ok: false, kind: "config", message: CONFIG_MESSAGE };
  }

  // Normalize base URL and path to avoid duplicate or trailing slashes
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const normalizedPath = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
  const deDuplicatedPath = normalizedPath.replace(/\/{2,}/g, "/");
  const cleanPath =
    deDuplicatedPath.length > 1
      ? deDuplicatedPath.replace(/\/+$/, "")
      : deDuplicatedPath;
  const fullUrl = `${cleanBase}${cleanPath}`;

  let authHeaders: Record<string, string> = {};
  if (options.requiresAuth) {
    const explicitAuth = extractHeader(init.headers, "Authorization");
    const validExplicitAuth = Boolean(
      explicitAuth &&
        explicitAuth.trim().length > 0 &&
        explicitAuth !== "Bearer undefined" &&
        explicitAuth !== "Bearer null",
    );

    if (validExplicitAuth) {
      authHeaders = {};
    } else {
      authHeaders = await getAuthHeaders();
      const tokenHeader = authHeaders.Authorization;
      if (
        !tokenHeader ||
        !tokenHeader.trim() ||
        tokenHeader === "Bearer undefined" ||
        tokenHeader === "Bearer null"
      ) {
        return {
          ok: false,
          kind: "error",
          message: AUTH_REQUIRED_MESSAGE,
          status: 401,
          code: "UNAUTHORIZED",
        };
      }
    }
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;

  const externalSignal = init.signal;
  const onExternalAbort = () => {
    controller.abort();
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  const timeoutId =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  try {
    const requestHeaders = new Headers(init.headers);
    if (!requestHeaders.has("Accept")) {
      requestHeaders.set("Accept", "application/json");
    }
    if (init.body && !requestHeaders.has("Content-Type")) {
      requestHeaders.set("Content-Type", "application/json");
    }
    if (authHeaders.Authorization && !requestHeaders.has("Authorization")) {
      requestHeaders.set("Authorization", authHeaders.Authorization);
    }

    const response = await fetch(fullUrl, {
      ...init,
      headers: requestHeaders,
      signal: controller.signal,
    });
    const body = await readJson(response);

    if (!response.ok && response.status === 404) {
      console.warn(
        `[API 404 Not Found] ${init.method ?? "GET"} ${fullUrl} returned 404 Not Found. Backend route path requested: "${cleanPath}".`,
      );
    }

    return { response, body: body as T | null };
  } catch {
    if (timedOut) {
      return {
        ok: false,
        kind: "network",
        code: "TIMEOUT",
        message: TIMEOUT_MESSAGE,
      };
    }
    return { ok: false, kind: "network", message: CONNECTIVITY_MESSAGE };
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

export async function interpretText(
  text: string,
  language: string,
  context?: InterpretContext | null,
): Promise<ApiResult<InterpretationResult>> {
  const baseUrl = getAiEngineUrl();
  if (!baseUrl) {
    return { ok: false, kind: "config", message: AI_CONFIG_MESSAGE };
  }

  const sanitizedContext = sanitizeInterpretContext(context);

  let response: Response;
  try {
    response = await fetch(`${baseUrl}/interpret`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(
        sanitizedContext
          ? { text, language, context: sanitizedContext }
          : { text, language },
      ),
    });
  } catch {
    return {
      ok: false,
      kind: "busy",
      code: "ENGINE_UNREACHABLE",
      message: DEFAULT_BUSY_MESSAGE,
    };
  }

  const body = await readJson(response);
  const retryAfterHeader = response.headers.get("Retry-After");

  if (!response.ok) {
    const errorPayload = (body ?? {}) as ErrorPayload;
    const isProviderBusy =
      response.status === 429 ||
      response.status === 503 ||
      errorPayload.error === "provider_busy" ||
      errorPayload.reply_kind === "busy";
    if (isProviderBusy) {
      const retryAfterSeconds = parseRetryAfterSeconds(
        errorPayload.retry_after_seconds,
        retryAfterHeader,
      );
      const customBusyMessage =
        (errorPayload.error === "provider_busy" &&
          typeof errorPayload.message === "string" &&
          errorPayload.message.trim()) ||
        (errorPayload.reply_kind === "busy" &&
          typeof errorPayload.question === "string" &&
          errorPayload.question.trim()) ||
        "";
      return {
        ok: false,
        kind: "busy",
        code: "PROVIDER_BUSY",
        message: customBusyMessage || DEFAULT_BUSY_MESSAGE,
        ...(retryAfterSeconds !== undefined
          ? { retry_after_seconds: retryAfterSeconds }
          : {}),
        status: response.status,
      };
    }
    return failureFromPayload(errorPayload, response.status, {
      retryAfterHeader,
    });
  }
  if (!isInterpretationResult(body)) {
    return {
      ok: false,
      kind: "error",
      message: "The AI engine returned an unexpected interpretation response.",
      status: response.status,
    };
  }
  if (body.type === "clarification") {
    const rawOptions = (body as { options?: unknown }).options;
    const replyKind = parseReplyKind(
      (body as { reply_kind?: unknown }).reply_kind,
    );
    const retryAfterSeconds =
      replyKind === "busy" ||
      (body as { retry_after_seconds?: unknown }).retry_after_seconds !==
        undefined
        ? parseRetryAfterSeconds(
            (body as { retry_after_seconds?: unknown }).retry_after_seconds,
            retryAfterHeader,
          )
        : undefined;
    const sanitized: InterpretationResult = {
      type: "clarification",
      question: body.question,
      missing_fields: body.missing_fields,
      ...(Array.isArray(rawOptions) ? { options: rawOptions } : {}),
      ...(replyKind ? { reply_kind: replyKind } : {}),
      ...(retryAfterSeconds !== undefined
        ? { retry_after_seconds: retryAfterSeconds }
        : {}),
    };
    return { ok: true, data: sanitized, status: response.status };
  }
  if (body.type === "update_event") {
    const trimmedMessage =
      typeof body.message === "string" && body.message.trim()
        ? body.message.trim()
        : undefined;
    const sanitized: InterpretationResult = {
      type: "update_event",
      event_id: body.event_id.trim(),
      event_type: body.event_type,
      data: { ...body.data },
      changes: sanitizeEventChanges(body.changes),
      ...(trimmedMessage ? { message: trimmedMessage } : {}),
    };
    return { ok: true, data: sanitized, status: response.status };
  }
  if (body.type === "bulk_delete") {
    const sanitized: InterpretationResult = {
      type: "bulk_delete",
      scope: body.scope.trim(),
      event_types: Array.isArray(body.event_types)
        ? [...body.event_types]
        : body.event_types ?? null,
      confirmed: Boolean(body.confirmed),
    };
    return { ok: true, data: sanitized, status: response.status };
  }
  return { ok: true, data: body, status: response.status };
}

export async function healthCheck(): Promise<ApiResult<HealthSuccess>> {
  const result = await request(
    "/api/v1/health",
    { method: "GET" },
    { timeoutMs: HEALTH_CHECK_TIMEOUT_MS },
  );
  if ("ok" in result) {
    return result;
  }

  const { response, body } = result;
  if (!response.ok) {
    return failureFromPayload(
      (body ?? {}) as ErrorPayload,
      response.status,
    );
  }

  const payload = body as HealthSuccess | null;
  if (!payload || typeof payload.status !== "string") {
    return {
      ok: false,
      kind: "error",
      message: "The business service returned an unexpected health response.",
      status: response.status,
    };
  }

  return { ok: true, data: payload, status: response.status };
}

export async function createEvent(
  payload: CreateEventRequest,
  initHeaders?: HeadersInit,
  options?: {
    timeoutMs?: number;
    signal?: AbortSignal;
    idempotencyKey?: string;
    allowOversell?: boolean;
  },
): Promise<ApiResult<CreateEventSuccess>> {
  const headers = new Headers(initHeaders);
  const trimmedKey = options?.idempotencyKey?.trim();
  if (trimmedKey) {
    headers.set("Idempotency-Key", trimmedKey);
  }

  const path = options?.allowOversell
    ? "/api/v1/events?allow_oversell=true"
    : "/api/v1/events";

  const result = await request(
    path,
    {
      method: "POST",
      body: JSON.stringify(payload),
      headers,
      signal: options?.signal,
    },
    {
      requiresAuth: true,
      timeoutMs: options?.timeoutMs ?? CREATE_EVENT_TIMEOUT_MS,
    },
  );
  if ("ok" in result) {
    if (result.code === "TIMEOUT") {
      return {
        ...result,
        message: CREATE_EVENT_TIMEOUT_MESSAGE,
      };
    }
    return result;
  }

  const { response, body } = result;
  const parsed = (body ?? {}) as ErrorPayload & {
    event?: CreateEventSuccess["event"];
    message?: string;
  };

  if (!response.ok || parsed.success === false) {
    return failureFromPayload(parsed, response.status);
  }

  if (parsed.success !== true || !parsed.event || !parsed.message) {
    return {
      ok: false,
      kind: "error",
      message: "The business service returned an unexpected event response.",
      status: response.status,
    };
  }

  return {
    ok: true,
    data: {
      success: true,
      event: parsed.event,
      message: parsed.message,
    },
    status: response.status,
  };
}

export async function queryBusiness(
  payload: QueryRequest,
  initHeaders?: HeadersInit,
): Promise<ApiResult<QuerySuccess>> {
  const result = await request(
    "/api/v1/query",
    {
      method: "POST",
      body: JSON.stringify(payload),
      headers: initHeaders,
    },
    { requiresAuth: true },
  );
  if ("ok" in result) {
    return result;
  }

  const { response, body } = result;
  const parsed = (body ?? {}) as ErrorPayload & {
    query_type?: string;
    result?: unknown;
  };

  if (!response.ok || parsed.success === false) {
    return failureFromPayload(parsed, response.status);
  }

  if (parsed.success !== true || typeof parsed.message !== "string") {
    return {
      ok: false,
      kind: "error",
      message: "The business service returned an unexpected query response.",
      status: response.status,
    };
  }

  return {
    ok: true,
    data: {
      success: true,
      query_type: parsed.query_type,
      result: parsed.result,
      message: parsed.message,
    },
    status: response.status,
  };
}

export async function getDashboardSummary(
  initHeaders?: HeadersInit,
): Promise<ApiResult<DashboardResponse>> {
  const result = await request<DashboardResponse>({
    path: "/api/v1/dashboard",
    method: "GET",
    headers: initHeaders,
    requiresAuth: true,
  });
  if ("ok" in result) {
    return result;
  }

  const { response, body } = result;
  const parsed = (body ?? {}) as ErrorPayload & Partial<DashboardResponse>;

  if (!response.ok) {
    return failureFromPayload(parsed as ErrorPayload, response.status);
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    !("sales_today" in parsed) ||
    !("expenses_today" in parsed) ||
    !("customer_debt" in parsed) ||
    !("inventory" in parsed)
  ) {
    return {
      ok: false,
      kind: "error",
      message: "The business service returned an unexpected dashboard response.",
      status: response.status,
    };
  }

  return {
    ok: true,
    data: parsed as DashboardResponse,
    status: response.status,
  };
}

export async function listEvents(
  filters?: ListEventsFilters,
  initHeaders?: HeadersInit,
  options?: {
    timeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<ApiResult<ListEventsSuccess>> {
  const queryString = buildEventsQueryString(filters);
  const result = await request(
    `/api/v1/events${queryString}`,
    {
      method: "GET",
      headers: initHeaders,
      signal: options?.signal,
    },
    {
      requiresAuth: true,
      timeoutMs: options?.timeoutMs,
    },
  );
  if ("ok" in result) {
    return result;
  }

  const { response, body } = result;
  const parsed = (body ?? {}) as ErrorPayload & {
    items?: unknown;
    total?: unknown;
    limit?: unknown;
    offset?: unknown;
  };

  if (!response.ok || parsed.success === false) {
    return failureFromPayload(parsed, response.status);
  }

  if (
    parsed.success !== true ||
    !Array.isArray(parsed.items) ||
    !parsed.items.every(isEventRecordObject) ||
    typeof parsed.total !== "number" ||
    !Number.isFinite(parsed.total) ||
    typeof parsed.limit !== "number" ||
    !Number.isFinite(parsed.limit) ||
    typeof parsed.offset !== "number" ||
    !Number.isFinite(parsed.offset)
  ) {
    return {
      ok: false,
      kind: "error",
      message: "The business service returned an unexpected records response.",
      status: response.status,
    };
  }

  return {
    ok: true,
    data: {
      success: true,
      items: parsed.items,
      total: parsed.total,
      limit: parsed.limit,
      offset: parsed.offset,
    },
    status: response.status,
  };
}

export async function getEvent(
  id: string,
  initHeaders?: HeadersInit,
  options?: {
    timeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<ApiResult<GetEventSuccess>> {
  const trimmedId = id.trim();
  if (!trimmedId) {
    return {
      ok: false,
      kind: "error",
      code: "VALIDATION_ERROR",
      message: "Record ID is required.",
      status: 400,
    };
  }

  const result = await request(
    `/api/v1/events/${encodeURIComponent(trimmedId)}`,
    {
      method: "GET",
      headers: initHeaders,
      signal: options?.signal,
    },
    {
      requiresAuth: true,
      timeoutMs: options?.timeoutMs,
    },
  );
  if ("ok" in result) {
    return result;
  }

  const { response, body } = result;
  const parsed = (body ?? {}) as ErrorPayload & {
    event?: unknown;
  };

  if (!response.ok || parsed.success === false) {
    return failureFromPayload(parsed, response.status, {
      notFoundMessage: RECORD_NOT_FOUND_MESSAGE,
    });
  }

  if (parsed.success !== true || !isEventRecordObject(parsed.event)) {
    return {
      ok: false,
      kind: "error",
      message: "The business service returned an unexpected record response.",
      status: response.status,
    };
  }

  return {
    ok: true,
    data: {
      success: true,
      event: parsed.event,
    },
    status: response.status,
  };
}

export async function updateEvent(
  id: string,
  data: Record<string, unknown>,
  initHeaders?: HeadersInit,
  options?: {
    timeoutMs?: number;
    signal?: AbortSignal;
    allowOversell?: boolean;
  },
): Promise<ApiResult<UpdateEventSuccess>> {
  const trimmedId = id.trim();
  if (!trimmedId) {
    return {
      ok: false,
      kind: "error",
      code: "VALIDATION_ERROR",
      message: "Record ID is required.",
      status: 400,
    };
  }

  const basePath = `/api/v1/events/${encodeURIComponent(trimmedId)}`;
  const path = options?.allowOversell
    ? `${basePath}?allow_oversell=true`
    : basePath;

  const result = await request(
    path,
    {
      method: "PATCH",
      body: JSON.stringify({ data }),
      headers: initHeaders,
      signal: options?.signal,
    },
    {
      requiresAuth: true,
      timeoutMs: options?.timeoutMs,
    },
  );
  if ("ok" in result) {
    return result;
  }

  const { response, body } = result;
  const parsed = (body ?? {}) as ErrorPayload & {
    event?: unknown;
    message?: unknown;
  };

  if (!response.ok || parsed.success === false) {
    return failureFromPayload(parsed, response.status, {
      notFoundMessage: RECORD_NOT_FOUND_MESSAGE,
    });
  }

  if (
    parsed.success !== true ||
    !isEventRecordObject(parsed.event) ||
    typeof parsed.message !== "string"
  ) {
    return {
      ok: false,
      kind: "error",
      message: "The business service returned an unexpected update response.",
      status: response.status,
    };
  }

  return {
    ok: true,
    data: {
      success: true,
      event: parsed.event,
      message: parsed.message,
    },
    status: response.status,
  };
}

export async function deleteEvent(
  id: string,
  initHeaders?: HeadersInit,
  options?: {
    timeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<ApiResult<DeleteEventSuccess>> {
  const trimmedId = id.trim();
  if (!trimmedId) {
    return {
      ok: false,
      kind: "error",
      code: "VALIDATION_ERROR",
      message: "Record ID is required.",
      status: 400,
    };
  }

  const result = await request(
    `/api/v1/events/${encodeURIComponent(trimmedId)}`,
    {
      method: "DELETE",
      headers: initHeaders,
      signal: options?.signal,
    },
    {
      requiresAuth: true,
      timeoutMs: options?.timeoutMs,
    },
  );
  if ("ok" in result) {
    return result;
  }

  const { response, body } = result;
  const parsed = (body ?? {}) as ErrorPayload & {
    event_id?: unknown;
    deleted_at?: unknown;
    message?: unknown;
  };

  if (!response.ok || parsed.success === false) {
    return failureFromPayload(parsed, response.status, {
      notFoundMessage: RECORD_NOT_FOUND_MESSAGE,
    });
  }

  if (
    parsed.success !== true ||
    typeof parsed.event_id !== "string" ||
    typeof parsed.deleted_at !== "string" ||
    typeof parsed.message !== "string"
  ) {
    return {
      ok: false,
      kind: "error",
      message: "The business service returned an unexpected delete response.",
      status: response.status,
    };
  }

  return {
    ok: true,
    data: {
      success: true,
      event_id: parsed.event_id,
      deleted_at: parsed.deleted_at,
      message: parsed.message,
    },
    status: response.status,
  };
}

export async function bulkDeleteEvents(
  payload: BulkDeleteEventsRequest,
  initHeaders?: HeadersInit,
  options?: {
    timeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<ApiResult<BulkDeleteEventsResponse>> {
  const bodyPayload: Record<string, unknown> = {
    confirm: payload.confirm,
  };
  if (payload.types !== undefined) {
    bodyPayload.types = payload.types;
  }

  const result = await request(
    "/api/v1/events/bulk-delete",
    {
      method: "POST",
      body: JSON.stringify(bodyPayload),
      headers: initHeaders,
      signal: options?.signal,
    },
    {
      requiresAuth: true,
      timeoutMs: options?.timeoutMs,
    },
  );
  if ("ok" in result) {
    return result;
  }

  const { response, body } = result;
  const parsed = (body ?? {}) as ErrorPayload & {
    deleted_count?: unknown;
    types?: unknown;
    deleted_at?: unknown;
    message?: unknown;
  };

  if (!response.ok || parsed.success === false) {
    return failureFromPayload(parsed, response.status);
  }

  const validTypes =
    parsed.types === undefined ||
    parsed.types === null ||
    (Array.isArray(parsed.types) &&
      parsed.types.every((item) => typeof item === "string"));
  const validDeletedAt =
    parsed.deleted_at === undefined ||
    parsed.deleted_at === null ||
    typeof parsed.deleted_at === "string";

  if (
    parsed.success !== true ||
    typeof parsed.deleted_count !== "number" ||
    !Number.isFinite(parsed.deleted_count) ||
    typeof parsed.message !== "string" ||
    !validTypes ||
    !validDeletedAt
  ) {
    return {
      ok: false,
      kind: "error",
      message: "The business service returned an unexpected bulk delete response.",
      status: response.status,
    };
  }

  return {
    ok: true,
    data: {
      success: true,
      deleted_count: parsed.deleted_count,
      types: Array.isArray(parsed.types) ? (parsed.types as string[]) : null,
      deleted_at:
        typeof parsed.deleted_at === "string" ? parsed.deleted_at : null,
      message: parsed.message,
    },
    status: response.status,
  };
}