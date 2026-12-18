export const EVENT_TYPES = [
  "sale",
  "sale_return",
  "expense",
  "purchase",
  "inventory_adjustment",
  "customer_debt",
  "debt_payment",
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

export type ForeignCurrencyMetadata = {
  original_amount?: number | null;
  original_currency?: string | null;
  exchange_rate?: number | null;
};

export type SaleEventData = ForeignCurrencyMetadata & {
  item: string;
  quantity: number;
  amount: number;
  currency?: string;
  customer?: string | null;
  paid_amount?: number | null;
  date?: string | null;
  unit?: string | null;
};

export type DebtPaymentEventData = ForeignCurrencyMetadata & {
  customer: string;
  amount: number;
  currency?: string;
  date?: string | null;
  note?: string | null;
};

export type CreateEventRequest = {
  business_id: string;
  language: string;
  event_type: EventType;
  data: Record<string, string | number | null>;
};

export type QueryRequest = {
  business_id: string;
  language: string;
  query: string;
};

export type InterpretationEventData = Record<string, string | number | null>;

export type InterpretPreviousResult = {
  type: "clarification";
  missing_fields: string[];
  question?: string;
};

export type RecentEventContext = ForeignCurrencyMetadata & {
  id: string;
  event_type: EventType;
  item?: string;
  quantity?: number;
  amount?: number;
  unit_price?: number;
  currency?: string;
  customer?: string;
  paid_amount?: number;
  date?: string;
};

export type InterpretContext = {
  original_text?: string;
  previous_result?: InterpretPreviousResult;
  known_items?: string[];
  known_items_total?: number;
  recent_items?: string[];
  recent_event?: RecentEventContext;
};

export type ClarificationReplyKind = "info" | "busy";

export type EventFieldChange = {
  from: string | number | null;
  to: string | number | null;
};

export type UpdateEventInterpretationResult = {
  type: "update_event";
  event_id: string;
  event_type: EventType;
  data: InterpretationEventData;
  changes: Record<string, EventFieldChange>;
  message?: string;
};

export interface BulkDeleteInterpretationResult {
  type: "bulk_delete";
  scope: string;
  event_types?: EventType[] | null;
  confirmed: boolean;
}

export type InterpretationResult =
  | {
      type: "create_event";
      event_type: EventType;
      data: InterpretationEventData;
    }
  | UpdateEventInterpretationResult
  | BulkDeleteInterpretationResult
  | {
      type: "query";
      query: string;
    }
  | {
      type: "clarification";
      question: string;
      missing_fields: string[];
      options?: string[];
      reply_kind?: ClarificationReplyKind;
      retry_after_seconds?: number;
    };

export type EventRecord = {
  id: string;
  event_type: string;
  language?: string;
  data: Record<string, unknown>;
  created_at?: string;
  updated_at?: string | null;
};

export type ListEventsFilters = {
  types?: readonly EventType[];
  start?: string;
  end?: string;
  limit?: number;
  offset?: number;
};

export type ListEventsSuccess = {
  success: true;
  items: EventRecord[];
  total: number;
  limit: number;
  offset: number;
};

export type GetEventSuccess = {
  success: true;
  event: EventRecord;
};

export type UpdateEventRequest = {
  data: Record<string, unknown>;
};

export type UpdateEventSuccess = {
  success: true;
  event: EventRecord;
  message: string;
};

export type DeleteEventSuccess = {
  success: true;
  event_id: string;
  deleted_at: string;
  message: string;
};

export interface BulkDeleteEventsRequest {
  confirm: boolean;
  types?: EventType[] | null;
}

export interface BulkDeleteEventsResponse {
  success: boolean;
  deleted_count: number;
  types?: string[] | null;
  deleted_at?: string | null;
  message: string;
}

export type CreateEventSuccess = {
  success: true;
  event: EventRecord;
  message: string;
};

export type KnownQueryType =
  | "sales_summary"
  | "expense_summary"
  | "inventory_status"
  | "inventory_value"
  | "low_stock"
  | "customer_debt";

export type QueryType = KnownQueryType | (string & {});

export type QuerySuccess = {
  success: true;
  query_type?: QueryType;
  result?: unknown;
  message: string;
};

export type HealthSuccess = {
  status: string;
};

export type ApiFailureKind =
  | "config"
  | "network"
  | "error"
  | "clarification"
  | "busy";

export type InsufficientStockDetails = {
  item: string;
  available: number;
  requested: number;
  unit: string | null;
};

export type ApiFailure = {
  ok: false;
  kind: ApiFailureKind;
  message: string;
  code?: string;
  missing_fields?: string[];
  options?: string[];
  reply_kind?: ClarificationReplyKind;
  retry_after_seconds?: number;
  status?: number;
  details?: InsufficientStockDetails;
};

export type InsufficientStockFailure = ApiFailure & {
  ok: false;
  kind: "error";
  code: "INSUFFICIENT_STOCK";
  status: 409;
  details: InsufficientStockDetails;
};

export type ApiSuccess<T> = {
  ok: true;
  data: T;
  status: number;
};

export type ApiResult<T> = ApiSuccess<T> | ApiFailure;

export interface SalesTodayMetric {
  amount: number;
  currency: string;
  count: number;
}

export interface ExpensesTodayMetric {
  amount: number;
  currency: string;
  count: number;
}

export interface CustomerDebtBreakdown {
  customer: string;
  amount: number;
  currency: string;
}

export interface CustomerDebtMetric {
  total: number;
  currency: string;
  customers: CustomerDebtBreakdown[];
}

export interface LowStockItem {
  item: string;
  quantity: number;
  unit: string;
}

export interface InventoryMetric {
  total_items: number;
  low_stock_count: number;
  items: LowStockItem[];
  all_items?: LowStockItem[];
}

export interface RecentActivityItem {
  id: string;
  type: string;
  description: string;
  amount: number | null;
  currency: string | null;
  timestamp: string;
}

export interface DashboardCurrencyBreakdown {
  sales_today?: Record<string, number>;
  expenses_today?: Record<string, number>;
  customer_debt?: Record<string, number>;
}

export interface DashboardResponse {
  sales_today: SalesTodayMetric;
  expenses_today: ExpensesTodayMetric;
  customer_debt: CustomerDebtMetric;
  inventory: InventoryMetric;
  recent_activity: RecentActivityItem[];
  currency_breakdown?: DashboardCurrencyBreakdown;
}
