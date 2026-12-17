import type { ApiResult, DeleteEventSuccess } from "@/lib/api/types";

export type UndoStatus = "idle" | "undoing" | "undone";

export type UndoState = {
  status: UndoStatus;
  error: string | null;
};

export type UndoAction =
  | { type: "start" }
  | { type: "succeed" }
  | { type: "fail"; error: string };

export const INITIAL_UNDO_STATE: UndoState = {
  status: "idle",
  error: null,
};

/**
 * Returns true only when an undo request may be initiated.
 * Prevents duplicate deletes while in flight or after completion.
 */
export function canStartUndo(state: UndoState | undefined): boolean {
  return (state ?? INITIAL_UNDO_STATE).status === "idle";
}

/**
 * Pure state machine for chat card Undo:
 *   idle -> undoing -> undone
 *   idle -> undoing -> idle (with error, keeping Undo retryable)
 * Double start while undoing or undone is a no-op.
 */
export function transitionUndoState(
  state: UndoState,
  action: UndoAction,
): UndoState {
  switch (action.type) {
    case "start":
      if (state.status !== "idle") {
        return state;
      }
      return { status: "undoing", error: null };
    case "succeed":
      if (state.status !== "undoing") {
        return state;
      }
      return { status: "undone", error: null };
    case "fail":
      if (state.status !== "undoing") {
        return state;
      }
      return { status: "idle", error: action.error };
  }
}

/**
 * Removes an item name from recent_items (case-insensitive) without mutating
 * the input array.
 */
export function removeRecentItem(
  recentItems: readonly string[],
  itemToRemove: string | null | undefined,
): string[] {
  if (!itemToRemove || !itemToRemove.trim()) {
    return [...recentItems];
  }
  const targetKey = itemToRemove.trim().toLowerCase();
  return recentItems.filter(
    (entry) => entry.trim().toLowerCase() !== targetKey,
  );
}

export type UndoExecutorResult = {
  executed: boolean;
  state: UndoState;
};

/**
 * Coordinates per-event Undo calls with an in-flight guard so rapid double
 * clicks cannot send two DELETE requests for the same event.
 */
export function createUndoExecutor(
  deleteFn: (eventId: string) => Promise<ApiResult<DeleteEventSuccess>>,
) {
  const states = new Map<string, UndoState>();
  const inFlight = new Set<string>();

  function getState(eventId: string): UndoState {
    return states.get(eventId) ?? INITIAL_UNDO_STATE;
  }

  async function execute(
    eventId: string,
    onStateChange?: (next: UndoState) => void,
  ): Promise<UndoExecutorResult> {
    const trimmedId = eventId.trim();
    const current = getState(trimmedId);
    if (!trimmedId || !canStartUndo(current) || inFlight.has(trimmedId)) {
      return { executed: false, state: current };
    }

    inFlight.add(trimmedId);
    const undoingState = transitionUndoState(current, { type: "start" });
    states.set(trimmedId, undoingState);
    onStateChange?.(undoingState);

    try {
      const result = await deleteFn(trimmedId);
      if (result.ok) {
        const undoneState = transitionUndoState(undoingState, {
          type: "succeed",
        });
        states.set(trimmedId, undoneState);
        onStateChange?.(undoneState);
        return { executed: true, state: undoneState };
      }

      const failedState = transitionUndoState(undoingState, {
        type: "fail",
        error: result.message || "Could not undo this record.",
      });
      states.set(trimmedId, failedState);
      onStateChange?.(failedState);
      return { executed: true, state: failedState };
    } catch {
      const failedState = transitionUndoState(undoingState, {
        type: "fail",
        error: "Unable to connect to the business service. Please try again.",
      });
      states.set(trimmedId, failedState);
      onStateChange?.(failedState);
      return { executed: true, state: failedState };
    } finally {
      inFlight.delete(trimmedId);
    }
  }

  return {
    getState,
    execute,
  };
}
