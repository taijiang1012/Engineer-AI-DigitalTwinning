import assert from "node:assert/strict";
import {
  buildFemStartOptions,
  canPauseRun,
  canResumeRun,
  canStopRun,
  formatCodeSystemLabel,
  formatRunStateLabel,
  isRunPausedOrPausing,
} from "../src/projects/femControl";

// T01: default "undecided" must never be recorded as an engineer commitment.
assert.deepEqual(
  buildFemStartOptions({ goal: "model", sourcesComplete: "undecided", codeSystem: "undecided" }),
  { scope: "model" },
);

// Explicit "yes" / "no" and code system are forwarded faithfully.
assert.deepEqual(
  buildFemStartOptions({ goal: "model", sourcesComplete: "yes", codeSystem: "US" }),
  { scope: "model", sources_complete: true, code_system: "US" },
);
assert.deepEqual(
  buildFemStartOptions({ goal: "full" as never, sourcesComplete: "no", codeSystem: "US+CN" }),
  { scope: "model", sources_complete: false, code_system: "US+CN" },
);
assert.deepEqual(
  buildFemStartOptions({ goal: "calibrate", sourcesComplete: "no", codeSystem: "CN" }),
  { scope: "full", sources_complete: false, code_system: "CN" },
);
assert.deepEqual(
  buildFemStartOptions({ goal: "calibrate", sourcesComplete: "undecided", codeSystem: "undecided" }),
  { scope: "full" },
);

// T08: pause / resume / stop state predicates.
assert.equal(isRunPausedOrPausing("paused"), true);
assert.equal(isRunPausedOrPausing("pause_requested"), true);
assert.equal(isRunPausedOrPausing("running"), false);
assert.equal(isRunPausedOrPausing("resuming"), false);
assert.equal(isRunPausedOrPausing("waiting"), false);
assert.equal(isRunPausedOrPausing("stopped"), false);

assert.equal(canPauseRun("running"), true);
assert.equal(canPauseRun("waiting"), true);
assert.equal(canPauseRun("resuming"), true);
assert.equal(canPauseRun("pause_requested"), false);
assert.equal(canPauseRun("paused"), false);
assert.equal(canPauseRun("stopped"), false);
assert.equal(canPauseRun("completed"), false);

assert.equal(canResumeRun("paused"), true);
assert.equal(canResumeRun("running"), false);
assert.equal(canResumeRun("pause_requested"), false);
assert.equal(canResumeRun("stopped"), false);

assert.equal(canStopRun("running"), true);
assert.equal(canStopRun("waiting"), true);
assert.equal(canStopRun("pause_requested"), true);
assert.equal(canStopRun("paused"), true);
assert.equal(canStopRun("resuming"), true);
assert.equal(canStopRun("stopped"), false);
assert.equal(canStopRun("completed"), false);
assert.equal(canStopRun("failed"), false);

// Bilingual labels.
assert.equal(formatRunStateLabel("pause_requested", false), "已请求暂停");
assert.equal(formatRunStateLabel("pause_requested", true), "Pause requested");
assert.equal(formatRunStateLabel("paused", false), "已暂停");
assert.equal(formatRunStateLabel("paused", true), "Paused");
assert.equal(formatRunStateLabel("resuming", false), "正在恢复");
assert.equal(formatRunStateLabel("running", true), "Running");
assert.equal(formatRunStateLabel("stopped", false), "已停止");

assert.equal(formatCodeSystemLabel(null, false), "未定");
assert.equal(formatCodeSystemLabel(undefined, true), "Undecided");
assert.equal(formatCodeSystemLabel("US+CN", false), "US+CN");

console.log("fem control checks passed");
