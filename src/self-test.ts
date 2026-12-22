/**
 * Self-test: validates state persistence and checkpoint/resume logic
 * without any external services (no Omega, no Tirion, no SonarQube).
 *
 * Run: STATE_FILE=test-state.json LOG_FILE=test-run.log node --import tsx src/self-test.ts
 *   or: node --import tsx src/self-test.ts  (uses defaults, cleans up after)
 */
import { unlinkSync, existsSync } from "node:fs";

// Set env BEFORE importing config-dependent modules
process.env.STATE_FILE = "test-state.json";
process.env.LOG_FILE = "test-run.log";

// Clean up any previous test state
for (const f of ["test-state.json", "test-run.log"]) {
  try { unlinkSync(f); } catch {}
}

// Dynamic import so config reads our env
const { loadState, checkpoint, addIssues, markFixed, markSkipped, getNextPending } = await import("./tools/state.js");
const { log } = await import("./tools/logger.js");
type Issue = import("./tools/state.js").Issue;

function assert(condition: boolean, msg: string) {
  if (!condition) {
    console.error(`❌ FAIL: ${msg}`);
    process.exit(1);
  }
  console.log(`✅ ${msg}`);
}

// 1. Fresh state
let state = loadState();
assert(state.issues.length === 0, "Fresh state has empty issue queue");
assert(state.runId.startsWith("nightshift-"), "Run ID generated");

// 2. Add issues
const testIssues: Issue[] = [
  { id: "test-1", source: "sonarqube", rule: "js:S1854", file: "src/app.ts", line: 10, message: "Remove unused variable", severity: "MAJOR", status: "pending" },
  { id: "test-2", source: "sonarqube", rule: "js:S3776", file: "src/utils.ts", line: 20, message: "Reduce complexity", severity: "CRITICAL", status: "pending" },
  { id: "test-3", source: "ci_failure", message: "Test assertion failed in auth.test.ts", severity: "BLOCKER", status: "pending" },
];
const added = addIssues(state, testIssues);
assert(added === 3, "Added 3 issues");

// 3. Checkpoint
checkpoint(state);
log("INFO", "Checkpoint saved");

// 4. Simulate "fix" first issue
const next = getNextPending(state);
assert(next?.id === "test-1", "Next pending is test-1 (first added)");
markFixed(state, "test-1");
assert(state.unflushedFixes === 1, "Unflushed fixes = 1");
checkpoint(state);

// 5. Skip second issue
markSkipped(state, "test-2", "Tirion timed out");
checkpoint(state);

// 6. Simulate crash + resume (reload from disk)
const resumed = loadState();
assert(resumed.issues.length === 3, "Resumed state has 3 issues");
assert(resumed.issues[0].status === "fixed", "Issue test-1 is fixed after resume");
assert(resumed.issues[1].status === "skipped", "Issue test-2 is skipped after resume");
assert(resumed.issues[2].status === "pending", "Issue test-3 is still pending after resume");

const nextAfterResume = getNextPending(resumed);
assert(nextAfterResume?.id === "test-3", "After resume, next pending is test-3 (skips fixed/skipped)");

// 7. Deduplication
const dupeAdded = addIssues(resumed, [testIssues[0]]);
assert(dupeAdded === 0, "Duplicate issue not re-added");

// Clean up
for (const f of ["test-state.json", "test-run.log"]) {
  try { unlinkSync(f); } catch {}
}

console.log("\n🎉 All self-tests passed! State persistence and checkpoint/resume logic is correct.");
console.log("The pull-the-plug test will work: kill → restart → resumes from next pending issue.");
