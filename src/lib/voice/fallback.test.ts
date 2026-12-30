import assert from "node:assert/strict";
import test from "node:test";
import {
  getVoxideFallbackReason,
  isVoxideConfigured,
  resolveVoiceMode,
  shouldUseFallbackVoice,
} from "./fallback";
import {
  classifyRecorderError,
  extensionForMimeType,
  filenameForMimeType,
  formatElapsedSeconds,
  pickSupportedMimeType,
} from "./media";

test("keeps Voxide as primary when enabled, keyed, and healthy", () => {
  for (const initState of ["idle", "initializing", "ready"] as const) {
    for (const status of [
      "idle",
      "connecting",
      "listening",
      "thinking",
      "speaking",
      "executing",
    ]) {
      const decision = resolveVoiceMode({
        voxideEnabled: true,
        hasVoxideKey: true,
        voxideInitState: initState,
        voxideStatus: status,
        voxideErrorCode: undefined,
        voxideErroredInSession: false,
        hasAiEngineUrl: true,
      });

      assert.deepEqual(decision, {
        mode: "voxide",
        shouldUseFallback: false,
      });
      assert.equal(
        shouldUseFallbackVoice({
          voxideEnabled: true,
          hasVoxideKey: true,
          voxideInitState: initState,
          voxideStatus: status,
          hasAiEngineUrl: true,
        }),
        false,
      );
    }
  }
});

test("uses Gemini fallback when Voxide is disabled by env", () => {
  const decision = resolveVoiceMode({
    voxideEnabled: false,
    hasVoxideKey: true,
    voxideInitState: "idle",
    hasAiEngineUrl: true,
  });

  assert.deepEqual(decision, {
    mode: "gemini_fallback",
    reason: "voxide_disabled",
    shouldUseFallback: true,
  });
});

test("uses Gemini fallback when Voxide public key is missing", () => {
  const decision = resolveVoiceMode({
    voxideEnabled: true,
    hasVoxideKey: false,
    voxideInitState: "idle",
    hasAiEngineUrl: true,
  });

  assert.deepEqual(decision, {
    mode: "gemini_fallback",
    reason: "voxide_missing_key",
    shouldUseFallback: true,
  });
});

test("uses Gemini fallback when Voxide init fails (403, network, etc.)", () => {
  const decision = resolveVoiceMode({
    voxideEnabled: true,
    hasVoxideKey: true,
    voxideInitState: "failed",
    voxideStatus: "idle",
    hasAiEngineUrl: true,
  });

  assert.deepEqual(decision, {
    mode: "gemini_fallback",
    reason: "voxide_init_failed",
    shouldUseFallback: true,
  });
});

test("uses Gemini fallback when Voxide reports usage_limit (out of credits)", () => {
  const decision = resolveVoiceMode({
    voxideEnabled: true,
    hasVoxideKey: true,
    voxideInitState: "failed",
    voxideStatus: "error",
    voxideErrorCode: "usage_limit",
    hasAiEngineUrl: true,
  });

  assert.deepEqual(decision, {
    mode: "gemini_fallback",
    reason: "voxide_usage_limit",
    shouldUseFallback: true,
  });

  const midSessionUsageLimit = resolveVoiceMode({
    voxideEnabled: true,
    hasVoxideKey: true,
    voxideInitState: "ready",
    voxideStatus: "idle",
    voxideErrorCode: "usage_limit",
    hasAiEngineUrl: true,
  });

  assert.deepEqual(midSessionUsageLimit, {
    mode: "gemini_fallback",
    reason: "voxide_usage_limit",
    shouldUseFallback: true,
  });
});

test("uses Gemini fallback when Voxide errors mid-session and keeps it sticky", () => {
  const liveError = resolveVoiceMode({
    voxideEnabled: true,
    hasVoxideKey: true,
    voxideInitState: "ready",
    voxideStatus: "error",
    hasAiEngineUrl: true,
  });
  assert.deepEqual(liveError, {
    mode: "gemini_fallback",
    reason: "voxide_session_error",
    shouldUseFallback: true,
  });

  const errorCodeOnly = resolveVoiceMode({
    voxideEnabled: true,
    hasVoxideKey: true,
    voxideInitState: "ready",
    voxideStatus: "idle",
    voxideErrorCode: "connection_failed",
    hasAiEngineUrl: true,
  });
  assert.deepEqual(errorCodeOnly, {
    mode: "gemini_fallback",
    reason: "voxide_session_error",
    shouldUseFallback: true,
  });

  const stickyAfterReset = resolveVoiceMode({
    voxideEnabled: true,
    hasVoxideKey: true,
    voxideInitState: "ready",
    voxideStatus: "idle",
    voxideErroredInSession: true,
    hasAiEngineUrl: true,
  });
  assert.deepEqual(stickyAfterReset, {
    mode: "gemini_fallback",
    reason: "voxide_session_error",
    shouldUseFallback: true,
  });
});

test("reports unavailable when Voxide cannot run and AI engine URL is not configured", () => {
  const decision = resolveVoiceMode({
    voxideEnabled: false,
    hasVoxideKey: false,
    voxideInitState: "idle",
    hasAiEngineUrl: false,
  });

  assert.deepEqual(decision, {
    mode: "unavailable",
    reason: "voxide_disabled",
    shouldUseFallback: false,
  });

  const runtimeUnavailable = resolveVoiceMode({
    voxideEnabled: true,
    hasVoxideKey: true,
    voxideInitState: "failed",
    hasAiEngineUrl: false,
  });
  assert.deepEqual(runtimeUnavailable, {
    mode: "unavailable",
    reason: "voxide_init_failed",
    shouldUseFallback: false,
  });

  const healthyWithoutEngineUrl = resolveVoiceMode({
    voxideEnabled: true,
    hasVoxideKey: true,
    voxideInitState: "ready",
    voxideStatus: "idle",
    hasAiEngineUrl: false,
  });
  assert.deepEqual(healthyWithoutEngineUrl, {
    mode: "voxide",
    shouldUseFallback: false,
  });

  assert.equal(
    getVoxideFallbackReason({
      voxideEnabled: true,
      hasVoxideKey: true,
      voxideInitState: "ready",
      voxideStatus: "idle",
    }),
    null,
  );
});

test("prefers on-device TinyASR when Voxide is disabled/failed and browser supports TinyASR", () => {
  // Voxide disabled + TinyASR supported -> tinyasr (even without AI engine URL)
  const offlineTinyAsr = resolveVoiceMode({
    voxideEnabled: false,
    hasVoxideKey: false,
    voxideInitState: "idle",
    tinyAsrEnabled: true,
    tinyAsrSupported: true,
    hasAiEngineUrl: false,
  });
  assert.deepEqual(offlineTinyAsr, {
    mode: "tinyasr",
    reason: "voxide_disabled",
    shouldUseFallback: true,
  });
  assert.equal(
    shouldUseFallbackVoice({
      voxideEnabled: false,
      hasVoxideKey: false,
      voxideInitState: "idle",
      tinyAsrEnabled: true,
      tinyAsrSupported: true,
      hasAiEngineUrl: false,
    }),
    true,
  );

  // Voxide runtime failure -> switches to tinyasr
  const runtimeFailure = resolveVoiceMode({
    voxideEnabled: true,
    hasVoxideKey: true,
    voxideInitState: "ready",
    voxideErrorCode: "usage_limit",
    tinyAsrEnabled: true,
    tinyAsrSupported: true,
    hasAiEngineUrl: true,
  });
  assert.deepEqual(runtimeFailure, {
    mode: "tinyasr",
    reason: "voxide_usage_limit",
    shouldUseFallback: true,
  });

  // Voxide healthy remains primary even when TinyASR is supported
  const voxidePrimary = resolveVoiceMode({
    voxideEnabled: true,
    hasVoxideKey: true,
    voxideInitState: "ready",
    voxideStatus: "idle",
    tinyAsrEnabled: true,
    tinyAsrSupported: true,
    hasAiEngineUrl: true,
  });
  assert.deepEqual(voxidePrimary, {
    mode: "voxide",
    shouldUseFallback: false,
  });

  // TinyASR explicitly disabled -> falls back to Gemini when AI engine URL is configured
  const tinyAsrDisabled = resolveVoiceMode({
    voxideEnabled: false,
    hasVoxideKey: false,
    voxideInitState: "idle",
    tinyAsrEnabled: false,
    tinyAsrSupported: true,
    hasAiEngineUrl: true,
  });
  assert.deepEqual(tinyAsrDisabled, {
    mode: "gemini_fallback",
    reason: "voxide_disabled",
    shouldUseFallback: true,
  });

  // TinyASR unsupported + no AI engine URL -> unavailable
  const unsupportedNoEngine = resolveVoiceMode({
    voxideEnabled: false,
    hasVoxideKey: false,
    voxideInitState: "idle",
    tinyAsrEnabled: true,
    tinyAsrSupported: false,
    hasAiEngineUrl: false,
  });
  assert.deepEqual(unsupportedNoEngine, {
    mode: "unavailable",
    reason: "voxide_disabled",
    shouldUseFallback: false,
  });
});

test("isVoxideConfigured checks both enabled flag and non-empty public key", () => {
  assert.equal(isVoxideConfigured(true, "vox_pub_abc123"), true);
  assert.equal(isVoxideConfigured(false, "vox_pub_abc123"), false);
  assert.equal(isVoxideConfigured(true, ""), false);
  assert.equal(isVoxideConfigured(true, "   "), false);
  assert.equal(isVoxideConfigured(true, undefined), false);
});

test("pickSupportedMimeType chooses first supported MIME type in priority order", () => {
  assert.equal(
    pickSupportedMimeType((mime) => mime === "audio/webm;codecs=opus" || mime === "audio/webm"),
    "audio/webm;codecs=opus",
  );
  assert.equal(
    pickSupportedMimeType((mime) => mime === "audio/ogg" || mime === "audio/mp4"),
    "audio/ogg",
  );
  assert.equal(
    pickSupportedMimeType((mime) => mime === "audio/mp4"),
    "audio/mp4",
  );
  assert.equal(
    pickSupportedMimeType(() => false),
    undefined,
  );
  assert.equal(
    pickSupportedMimeType((mime) => {
      if (mime === "audio/webm;codecs=opus") throw new Error("unsupported check");
      return mime === "audio/webm";
    }),
    "audio/webm",
  );
});

test("extensionForMimeType and filenameForMimeType handle codec parameters cleanly", () => {
  assert.equal(extensionForMimeType("audio/webm;codecs=opus"), "webm");
  assert.equal(filenameForMimeType("audio/webm;codecs=opus"), "recording.webm");
  assert.equal(filenameForMimeType("audio/ogg;codecs=opus"), "recording.ogg");
  assert.equal(filenameForMimeType("audio/mp4"), "recording.mp4");
  assert.equal(filenameForMimeType("audio/mpeg"), "recording.mp3");
  assert.equal(filenameForMimeType("audio/wav"), "recording.wav");
  assert.equal(filenameForMimeType(undefined), "recording.webm");
});

test("classifyRecorderError and formatElapsedSeconds handle common edge cases", () => {
  assert.equal(classifyRecorderError({ name: "NotAllowedError" }), "permission_denied");
  assert.equal(classifyRecorderError({ name: "PermissionDeniedError" }), "permission_denied");
  assert.equal(classifyRecorderError({ name: "SecurityError" }), "permission_denied");
  assert.equal(classifyRecorderError({ name: "NotFoundError" }), "no_microphone");
  assert.equal(classifyRecorderError({ name: "DevicesNotFoundError" }), "no_microphone");
  assert.equal(classifyRecorderError({ name: "NotSupportedError" }), "unsupported");
  assert.equal(classifyRecorderError(new Error("boom")), "recording_failed");

  assert.equal(formatElapsedSeconds(0), "0:00");
  assert.equal(formatElapsedSeconds(7), "0:07");
  assert.equal(formatElapsedSeconds(30), "0:30");
  assert.equal(formatElapsedSeconds(65), "1:05");
  assert.equal(formatElapsedSeconds(-3), "0:00");
  assert.equal(formatElapsedSeconds(Number.NaN), "0:00");
});
