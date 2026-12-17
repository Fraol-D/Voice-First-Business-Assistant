import assert from "node:assert/strict";
import test from "node:test";
import {
  canStartUndo,
  createUndoExecutor,
  INITIAL_UNDO_STATE,
  removeRecentItem,
  transitionUndoState,
  type UndoState,
} from "./undo";
import type { ApiResult, DeleteEventSuccess } from "@/lib/api/types";

test("transitionUndoState follows idle -> undoing -> undone and error keeps undo retryable", () => {
  assert.equal(canStartUndo(INITIAL_UNDO_STATE), true);

  const undoing = transitionUndoState(INITIAL_UNDO_STATE, { type: "start" });
  assert.deepEqual(undoing, { status: "undoing", error: null });
  assert.equal(canStartUndo(undoing), false);

  // Double start while undoing is a no-op
  assert.strictEqual(transitionUndoState(undoing, { type: "start" }), undoing);

  // Failure returns to idle with error so user can retry
  const failed = transitionUndoState(undoing, {
    type: "fail",
    error: "Record not found.",
  });
  assert.deepEqual(failed, { status: "idle", error: "Record not found." });
  assert.equal(canStartUndo(failed), true);

  // Retry clears previous error and succeeds -> undone
  const retrying = transitionUndoState(failed, { type: "start" });
  assert.deepEqual(retrying, { status: "undoing", error: null });

  const undone = transitionUndoState(retrying, { type: "succeed" });
  assert.deepEqual(undone, { status: "undone", error: null });
  assert.equal(canStartUndo(undone), false);

  // Starting again after undone is a no-op
  assert.strictEqual(transitionUndoState(undone, { type: "start" }), undone);
});

test("createUndoExecutor prevents double delete on rapid double clicks and after undone", async () => {
  let deleteCalls = 0;
  let resolveDelete!: (value: ApiResult<DeleteEventSuccess>) => void;

  const executor = createUndoExecutor(async () => {
    deleteCalls += 1;
    return await new Promise<ApiResult<DeleteEventSuccess>>((resolve) => {
      resolveDelete = resolve;
    });
  });

  const transitions: UndoState[] = [];
  const firstCall = executor.execute("evt_123", (s) => transitions.push(s));
  const secondCall = executor.execute("evt_123", (s) => transitions.push(s));

  assert.equal(deleteCalls, 1, "Double click while in flight must not send two deletes");
  assert.deepEqual(executor.getState("evt_123"), { status: "undoing", error: null });

  const secondResult = await secondCall;
  assert.equal(secondResult.executed, false);

  resolveDelete({
    ok: true,
    status: 200,
    data: {
      success: true,
      event_id: "evt_123",
      deleted_at: "2026-10-08T12:00:00Z",
      message: "Record deleted.",
    },
  });

  const firstResult = await firstCall;
  assert.equal(firstResult.executed, true);
  assert.deepEqual(firstResult.state, { status: "undone", error: null });
  assert.deepEqual(transitions, [
    { status: "undoing", error: null },
    { status: "undone", error: null },
  ]);

  // Subsequent click after undone does not send another delete
  const thirdResult = await executor.execute("evt_123");
  assert.equal(thirdResult.executed, false);
  assert.equal(deleteCalls, 1);
});

test("createUndoExecutor exposes error and permits retry after failed delete", async () => {
  let attempt = 0;
  const executor = createUndoExecutor(async (eventId) => {
    attempt += 1;
    if (attempt === 1) {
      return {
        ok: false,
        kind: "network",
        message: "Unable to connect to the business service. Please try again.",
      };
    }
    return {
      ok: true,
      status: 200,
      data: {
        success: true,
        event_id: eventId,
        deleted_at: "2026-10-08T12:05:00Z",
        message: "Record deleted.",
      },
    };
  });

  const first = await executor.execute("evt_retry");
  assert.equal(first.executed, true);
  assert.equal(first.state.status, "idle");
  assert.match(first.state.error ?? "", /Unable to connect/i);

  const retry = await executor.execute("evt_retry");
  assert.equal(retry.executed, true);
  assert.deepEqual(retry.state, { status: "undone", error: null });
  assert.equal(attempt, 2);
});

test("removeRecentItem removes item case-insensitively without mutating input", () => {
  const original = ["Shoes", "Socks", "Jackets"];
  const after = removeRecentItem(original, "  shoes ");
  assert.deepEqual(after, ["Socks", "Jackets"]);
  assert.deepEqual(original, ["Shoes", "Socks", "Jackets"]);

  assert.deepEqual(removeRecentItem(original, null), original);
  assert.deepEqual(removeRecentItem(original, "   "), original);
});
