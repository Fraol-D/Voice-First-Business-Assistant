import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { InterpretationResult } from "@/lib/api/types";
import { formatTranslation } from "@/lib/i18n";
import {
  BUSY_BADGE_KEY,
  canRetryBusyMessage,
  createBusyRetryState,
  DEFAULT_BUSY_MESSAGE,
  parseRetryAfterSeconds,
  remainingRetrySeconds,
  resolveBusyDisplayMessage,
  retryBusyMessage,
} from "./busy";
import {
  isBusyReply,
  isInformationalReply,
  prepareInterpretationRequest,
  resolveAssistantTurn,
  type PendingClarification,
} from "./clarification";

test("isBusyReply and resolveAssistantTurn treat reply_kind 'busy' as a busy action, not a pending clarification", () => {
  const busyInterpretation: InterpretationResult = {
    type: "clarification",
    question: DEFAULT_BUSY_MESSAGE,
    missing_fields: [],
    reply_kind: "busy",
    retry_after_seconds: 45,
  };

  assert.equal(isBusyReply(busyInterpretation), true);
  assert.equal(isInformationalReply(busyInterpretation), false);

  // Fresh turn -> returns action "busy", never creates pending clarification
  let pending: PendingClarification | null = null;
  const freshPrepared = prepareInterpretationRequest(
    pending,
    "I sold 3 shoes for 9000 birr",
  );
  const freshResolution = resolveAssistantTurn({
    userText: "I sold 3 shoes for 9000 birr",
    continues: freshPrepared.continues,
    interpretation: busyInterpretation,
  });

  assert.deepEqual(freshResolution, {
    action: "busy",
    text: DEFAULT_BUSY_MESSAGE,
    retryAfterSeconds: 45,
  });
  if (freshResolution.action === "clarification") {
    pending = freshResolution.pending;
  }
  assert.equal(pending, null);

  // Next user message is NOT captured by the busy reply
  const nextTurn = prepareInterpretationRequest(pending, "3000 birr");
  assert.equal(nextTurn.continues, null);
  assert.equal(nextTurn.text, "3000 birr");
});

test("retryBusyMessage respects retry_after_seconds countdown and resends the last user text", async () => {
  const resent: string[] = [];
  const startMs = 1_700_000_000_000;
  const state = createBusyRetryState("  I sold 3 shoes for 9000 birr  ", 30, startMs);

  assert.equal(state.lastText, "I sold 3 shoes for 9000 birr");
  assert.equal(state.retryAfterSeconds, 30);
  assert.equal(remainingRetrySeconds(state, startMs), 30);
  assert.equal(remainingRetrySeconds(state, startMs + 10_500), 20);
  assert.equal(canRetryBusyMessage(state, startMs + 10_500), false);

  // Blocked while cooldown is active
  const earlyAttempt = await retryBusyMessage(
    state,
    (text) => {
      resent.push(text);
    },
    { nowMs: startMs + 10_500 },
  );
  assert.equal(earlyAttempt, false);
  assert.equal(resent.length, 0);

  // Allowed once cooldown elapses -> resends exact last user text
  assert.equal(remainingRetrySeconds(state, startMs + 30_000), 0);
  assert.equal(canRetryBusyMessage(state, startMs + 30_000), true);
  const readyAttempt = await retryBusyMessage(
    state,
    async (text) => {
      resent.push(text);
    },
    { nowMs: startMs + 30_000 },
  );
  assert.equal(readyAttempt, true);
  assert.deepEqual(resent, ["I sold 3 shoes for 9000 birr"]);

  // Immediate retry when retry_after_seconds is omitted
  const immediateState = createBusyRetryState(
    "How much did I sell today?",
    undefined,
    startMs,
  );
  assert.equal(canRetryBusyMessage(immediateState, startMs), true);
  const immediateAttempt = await retryBusyMessage(
    immediateState,
    (text) => {
      resent.push(text);
    },
    { nowMs: startMs },
  );
  assert.equal(immediateAttempt, true);
  assert.deepEqual(resent, [
    "I sold 3 shoes for 9000 birr",
    "How much did I sell today?",
  ]);

  // Blank or null state does nothing
  assert.equal(await retryBusyMessage(null, () => { resent.push("nope"); }), false);
  assert.equal(
    await retryBusyMessage(createBusyRetryState("   "), () => { resent.push("nope"); }),
    false,
  );
});

test("parseRetryAfterSeconds and resolveBusyDisplayMessage handle headers, dates, and localized strings", () => {
  const now = Date.UTC(2026, 9, 8, 12, 0, 0);
  assert.equal(parseRetryAfterSeconds(60, "30", now), 60);
  assert.equal(parseRetryAfterSeconds(undefined, "45", now), 45);
  assert.equal(
    parseRetryAfterSeconds(undefined, "Thu, 08 Oct 2026 12:01:00 GMT", now),
    60,
  );
  assert.equal(parseRetryAfterSeconds(0, null, now), undefined);
  assert.equal(parseRetryAfterSeconds(-5, "invalid", now), undefined);

  assert.equal(
    resolveBusyDisplayMessage(DEFAULT_BUSY_MESSAGE, "Localized busy"),
    "Localized busy",
  );
  assert.equal(
    resolveBusyDisplayMessage("", "Localized busy"),
    "Localized busy",
  );
  assert.equal(
    resolveBusyDisplayMessage("Custom busy notice", "Localized busy"),
    "Custom busy notice",
  );

  // Verify en and am i18n keys for busy flow
  assert.equal(formatTranslation(BUSY_BADGE_KEY, undefined, "en"), "Busy");
  assert.equal(
    formatTranslation("assistant.busyMessage", undefined, "en"),
    DEFAULT_BUSY_MESSAGE,
  );
  assert.equal(formatTranslation("assistant.tryAgain", undefined, "en"), "Try again");
  assert.equal(
    formatTranslation("assistant.tryAgainIn", { seconds: 15 }, "en"),
    "Try again in 15s",
  );
  assert.equal(
    formatTranslation("voice.errors.providerBusy", undefined, "en"),
    DEFAULT_BUSY_MESSAGE,
  );

  for (const key of [
    BUSY_BADGE_KEY,
    "assistant.busyMessage",
    "assistant.tryAgain",
    "voice.errors.providerBusy",
  ]) {
    const am = formatTranslation(key, undefined, "am");
    assert.notEqual(am, key);
    assert.ok(am.trim().length > 0);
  }
  const amCountdown = formatTranslation("assistant.tryAgainIn", { seconds: 15 }, "am");
  assert.notEqual(amCountdown, "assistant.tryAgainIn");
  assert.match(amCountdown, /15/);

  // Verify assistant workspace wires busy responses without setting pendingClarification
  const workspaceSource = readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "../../components/assistant/assistant-workspace.tsx",
    ),
    "utf8",
  );
  assert.match(workspaceSource, /if \(result\.kind === "busy"\)/);
  assert.match(workspaceSource, /if \(resolution\.action === "busy"\)/);
  assert.match(workspaceSource, /handleRetryBusyMessage/);
});
