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
  { id: "test-1", source: "sonarqube", rule: "js:S1854", file: "src/app.ts", line: 10, message: "Remove unused variable", severity: "BLOCKER", status: "pending" },
  { id: "test-2", source: "sonarqube", rule: "js:S3776", file: "src/utils.ts", line: 20, message: "Reduce complexity", severity: "CRITICAL", status: "pending" },
  { id: "test-3", source: "ci_failure", message: "Test assertion failed in auth.test.ts", severity: "MAJOR", status: "pending" },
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

// 8. Already-resolved issues and grouping
const { markResolved, successRate } = await import("./tools/state.js");
const { parseChangedLines, groupFor } = await import("./tools/resolve.js");
const lines = parseChangedLines("@@ -5 +5 @@ x\n@@ -10,2 +10,3 @@\n@@ -20,0 +22,4 @@\n");
assert([5, 10, 11].every(n => lines.has(n)) && lines.size === 3, "Changed lines parsed; pure insertions change none");
const mk = (id: string, file: string, line: number): Issue =>
  ({ id, source: "sonarqube", rule: "sh:1", file, line, message: "m", severity: "MAJOR", status: "pending" });
addIssues(resumed, [mk("g1", "a.sh", 1), mk("g2", "a.sh", 2), mk("g3", "b.sh", 1)]);
const byId = (id: string) => resumed.issues.find(i => i.id === id)!;
assert(groupFor(resumed, byId("g1")).map(i => i.id).join() === "g1,g2", "Same rule and file are grouped");
byId("g2").solo = true;
assert(groupFor(resumed, byId("g1")).length === 1, "Issues from a failed group are retried alone");
markResolved(resumed, "g2", "abc1234");
assert(byId("g2").status === "resolved" && getNextPending(resumed)?.id !== "g2", "Resolved issues are not picked up again");
assert(successRate(31, 28) === 53 && successRate(0, 0) === 0, "Success rate counts only real attempts");

// 9. CI diagnosis
const { yamlErrors, errorExcerpt } = await import("./tools/github.js");
const bad = yamlErrors("ci.yml", "jobs:\n  a:\n    run: pip install --only-binary :all: x==1\n");
assert(bad.length > 0 && bad[0].startsWith("ci.yml line 3"), "Broken workflow YAML is located by file and line");
assert(yamlErrors("ci.yml", "jobs:\n  a:\n    run: 'pip install --only-binary :all: x==1'\n").length === 0, "Quoted version is valid");
assert(errorExcerpt(`${"setup noise\n".repeat(2000)}the real reason\n##[error]exit 1\ncleanup`).includes("the real reason"), "Log excerpt keeps the lines before the error");

// Clean up
for (const f of ["test-state.json", "test-run.log"]) {
  try { unlinkSync(f); } catch {}
}

console.log("\n🎉 All self-tests passed! State persistence and checkpoint/resume logic is correct.");
console.log("The pull-the-plug test will work: kill → restart → resumes from next pending issue.");
