/**
 * NightShift On-Call — Autonomous Overnight CI Guardian + Code Health Agent
 *
 * Priority loop:
 *   HIGH: Check CI for failures → diagnose → fix via Tirion → validate → commit
 *   LOW:  Process SonarQube backlog → fix via Tirion → validate → commit
 *
 * Checkpoints after every action. Kill and restart = resume from where we left off.
 */
import { runAgentWithFallback } from "./tools/run-agent.js";
import { gitInRepo } from "./tools/github.js";
import { resetTirionAttempts } from "./tools/omega-tools.js";
import { killActiveTirion } from "./tools/tirion.js";
import { config } from "./config.js";
import { log } from "./tools/logger.js";

/** Extract text from agent result.content (may be string or ContentPart[]) */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((p: any) => p.text ?? "").join("");
  return String(content ?? "");
}
import { loadState, checkpoint, getNextPending, addIssues, markFixed, markSkipped, type RunState, type Issue } from "./tools/state.js";
import { getSonarIssues, getSonarMetrics } from "./tools/sonarqube.js";
import { watcherAgent } from "./agents/watcher.js";
import { fixerAgent } from "./agents/fixer.js";
import { generateReport, writeBasicReport } from "./report.js";
import { changedLines, describeLines, groupFor, sweepResolved } from "./tools/resolve.js";
import { pushFixes, publishReport, reportIsDue } from "./tools/publish.js";

// --- Graceful shutdown ---
let running = true;
let state: RunState;

function shutdown(signal: string) {
  if (!running) { log("WARN", `Second ${signal}: exiting now`); process.exit(0); }
  log("INFO", `Received ${signal}, checkpointing and exiting...`);
  running = false;
  if (state) checkpoint(state); // an issue being fixed is saved as in_progress and resumes next start
  const killed = killActiveTirion();
  if (killed) log("INFO", `Stopped ${killed} running Tirion process(es)`);
  if (state) writeBasicReport(state); // a report exists even if the reporter agent never finishes
  // Let the loop unwind and the reporter agent write the full report; give up after 2 minutes.
  setTimeout(() => { log("WARN", "Reporter took too long; keeping the basic report"); process.exit(0); }, 120_000).unref();
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGHUP", () => shutdown("SIGHUP")); // terminal window closed

// --- Main loop ---

async function scanSonarBacklog(state: RunState): Promise<number> {
  log("INFO", "Scanning SonarQube for issues...");
  const issues = await getSonarIssues(1, 500);
  const added = addIssues(state, issues);
  if (added > 0) {
    log("INFO", `Added ${added} new SonarQube issues to queue (total: ${state.issues.length})`);
  }
  return added;
}

async function handleCIFailures(state: RunState): Promise<number> {
  log("INFO", "Checking CI for failures...");
  const checkedAt = new Date().toISOString(); // before the check, so a failure during it isn't missed
  try {
    const result = await runAgentWithFallback(
      watcherAgent,
      `Check for CI failures since: ${state.ciCheckedAt ?? state.startedAt}. Return JSON array of failures.`,
    );

    // Parse watcher's response for failure info
    const content = textOf(result.content);
    let failures: Array<{ runId: number; diagnosis: string }> = [];
    try {
      // Try to extract JSON from the response
      const start = content.indexOf("["), end = content.lastIndexOf("]");
      if (start !== -1 && end > start) failures = JSON.parse(content.slice(start, end + 1));
    } catch {
      // Not JSON — no failures or couldn't parse
    }

    // Queue every new failure and save it together with the check time: a crash can't lose one.
    const queued: Array<{ issue: Issue; diagnosis: string }> = [];
    for (const f of failures) {
      const id = `ci-${f.runId}`;
      if (state.issues.some(i => i.id === id)) continue;
      const issue: Issue = { id, source: "ci_failure", message: String(f.diagnosis ?? "CI failure"), severity: "BLOCKER", status: "pending" };
      state.issues.push(issue);
      queued.push({ issue, diagnosis: issue.message });
    }
    state.ciCheckedAt = checkedAt;
    checkpoint(state);

    if (failures.length === 0) {
      log("INFO", "No CI failures found");
      return 0;
    }

    log("WARN", `Found ${failures.length} CI failure(s)!`);

    for (const { issue, diagnosis } of queued) {
      if (!running) break;
      const issueId = issue.id;
      issue.status = "in_progress";
      checkpoint(state);

      log("INFO", `Fixing CI failure: ${diagnosis.slice(0, 100)}`);

      try {
        resetTirionAttempts();
        const headBefore = await gitInRepo(["rev-parse", "HEAD"]);
        const fixResult = await runAgentWithFallback(
          fixerAgent,
          `Fix this CI failure:\n${diagnosis}\n\nUse fix_with_tirion to implement the fix, then commit if successful. ` +
          `Fix the code, not the check: never weaken, disable or rewrite a CI check, linter or validation workflow to make it pass. ` +
          `If the failure is about the pull request itself (its title or description) rather than the code, do not change any files; report it as skipped.`,
        );
        const output = textOf(fixResult.content);
        // Same ground truth as backlog fixes: a new commit means fixed.
        const headAfter = await gitInRepo(["rev-parse", "HEAD"]);
        if (headAfter !== headBefore) {
          markFixed(state, issueId, headAfter.slice(0, 7));
          log("FIX", `CI fix applied: ${issueId} (${headAfter.slice(0, 7)})`);
        } else if (!running) {
          log("INFO", `Interrupted while fixing ${issueId}; it resumes on the next start`);
        } else {
          markSkipped(state, issueId, output.slice(0, 300) || "No commit was made");
          log("SKIP", `CI fix skipped: ${issueId}`);
        }
      } catch (err) {
        if (running) markSkipped(state, issueId, String(err));
        log("ERROR", `CI fix error: ${err}`);
      } finally {
        await discardUncommitted(); // never leave a half-made CI edit for the next fix to commit
      }

      checkpoint(state);
    }

    return failures.length;
  } catch (err) {
    log("ERROR", `CI check failed: ${err}`);
    return 0;
  }
}

let quotaBackoffUntil = 0;

/** Rate-limit / no-credit / quota failures from any provider. */
function isQuotaError(err: unknown): boolean {
  return /\b(402|429)\b|quota|rate.?limit|RESOURCE_EXHAUSTED|Payment Required|subscription/i.test(String((err as Error)?.message ?? err));
}

/** Throw away edits a skipped fix left behind, so the next issue starts from a clean tree. */
async function discardUncommitted(): Promise<void> {
  try {
    if (await gitInRepo(["status", "--porcelain"])) {
      await gitInRepo(["reset", "--hard", "HEAD"]);
      await gitInRepo(["clean", "-fd"]);
      log("INFO", "Discarded uncommitted changes left by an unfinished fix");
    }
  } catch (err) {
    log("WARN", `Could not clean target repo: ${err}`);
  }
}

/** Record and checkpoint the step an issue has reached, so a crash resumes from here. */
function saveStep(state: RunState, issue: { id: string; step?: string }, step: string): void {
  issue.step = step;
  checkpoint(state);
  log("INFO", `Step ${step}: ${issue.id} (saved)`);
}

/** Stop Tirion processes a crashed earlier run left behind in the target repo. */
async function killOrphanedTirion(): Promise<void> {
  try {
    const { execFileSync } = await import("node:child_process");
    const out = execFileSync("pgrep", ["-f", `tirion.*--cd ${config.targetRepoPath}`], { encoding: "utf-8" }).trim();
    const pids = out.split("\n").map(Number).filter(p => p && p !== process.pid);
    for (const pid of pids) { try { process.kill(pid, "SIGTERM"); } catch { /* already gone */ } }
    if (pids.length) log("INFO", `Stopped ${pids.length} Tirion process(es) left over from the crashed run`);
  } catch { /* pgrep exits 1 when nothing matches */ }
}

async function fixNextSonarIssue(state: RunState): Promise<boolean> {
  if (await sweepResolved(state)) checkpoint(state);
  const issue = getNextPending(state);
  if (!issue) return false;
  const group = groupFor(state, issue);

  issue.status = "in_progress";
  issue.headAtStart = await gitInRepo(["rev-parse", "HEAD"]);
  saveStep(state, issue, "1/3 claimed");  // a crash or kill from here on resumes this same issue
  log("INFO", `Fixing: [${issue.severity}] ${issue.rule ?? "unknown"} in ${issue.file ?? "unknown"}:${issue.line ?? "?"} — ${issue.message.slice(0, 80)}${group.length > 1 ? ` (+${group.length - 1} more in this file)` : ""}`);

  try {
    const prompt = issue.rule
      ? `Fix SonarQube issue ${issue.rule} in file ${issue.file}: ${issue.message}\n` +
        `${group.length > 1 ? `Fix all ${group.length} of these occurrences in one change` : "The flagged code"} ` +
        `(line numbers may have shifted, so find the code itself):\n${await describeLines(group)}`
      : `Fix this issue: ${issue.message}`;

    resetTirionAttempts();
    const headBefore = issue.headAtStart!;
    saveStep(state, issue, "2/3 Tirion fixing");
    const result = await runAgentWithFallback(
      fixerAgent,
      `Fix this code quality issue:\n${prompt}\n\nUse fix_with_tirion to implement the fix. If the change is a genuine improvement, commit with message "fix(${issue.rule ?? "quality"}): ${issue.message.slice(0, 60)}". If Tirion can't fix it, or the issue is a false positive, or the only "fix" would game the rule, do not commit and explain why it was skipped.`,
    );
    const output = textOf(result.content);

    // Ground truth is the repo, not the agent's wording: a new commit means fixed.
    const headAfter = await gitInRepo(["rev-parse", "HEAD"]);
    if (headAfter === headBefore && !running) {
      log("INFO", `Interrupted while fixing ${issue.id}; it stays in progress and resumes on the next start`);
    } else if (headAfter !== headBefore) {
      saveStep(state, issue, "3/3 committed");
      const sha = headAfter.slice(0, 7);
      // The rest of the group counts only where Git shows the flagged line really changed.
      const lines = group.length > 1 ? await changedLines(issue.file!) : new Set<number>();
      for (const i of group.filter(i => i === issue || lines.has(i.line!))) {
        markFixed(state, i.id, sha);
        log("FIX", `Fixed: ${i.id} (${sha})`);
      }
    } else {
      for (const i of group) if (i !== issue) i.solo = true;
      markSkipped(state, issue.id, output.slice(0, 300) || "No commit was made");
      log("SKIP", `Skipped: ${issue.id} — ${output.slice(0, 100)}`);
    }
  } catch (err) {
    if (!running) {
      // Stopped mid-fix (Ctrl+C also kills Tirion): not the issue's fault, resume it next start.
      log("INFO", `Interrupted while fixing ${issue.id}; it stays in progress and resumes on the next start`);
    } else if (isQuotaError(err)) {
      // Every model is rate-limited or out of credits: not the issue's fault, so keep it queued.
      issue.status = "pending";
      const pause = config.quotaBackoffMs + Math.floor(Math.random() * config.quotaBackoffJitterMs);
      quotaBackoffUntil = Date.now() + pause;
      log("WARN", `All models are out of quota; ${issue.id} goes back in the queue. Pausing ${Math.round(pause / 60000)} min.`);
    } else {
      for (const i of group) if (i !== issue) i.solo = true;
      markSkipped(state, issue.id, String(err));
      log("ERROR", `Fix error for ${issue.id}: ${err}`);
    }
  } finally {
    await discardUncommitted();
  }

  checkpoint(state);
  return true;
}

// --- Entry point ---

let publishing = false;

/** Publish the scheduled report on time, even while a long fix is still running. */
async function publishIfDue(): Promise<void> {
  if (publishing || !running || !reportIsDue(state)) return;
  publishing = true;
  try {
    await publishReport(state, `scheduled ${config.reportAt}`);
  } catch (err) {
    log("WARN", `Scheduled report failed, retrying shortly: ${err}`);
  } finally {
    publishing = false;
  }
}

async function main() {
  log("INFO", "=== NightShift On-Call Agent Starting ===");
  log("INFO", `Target repo: ${config.githubRepo}`);
  log("INFO", `Cycle interval: ${config.cycleIntervalMs / 1000}s`);

  // Load or init state (pull-the-plug safe)
  state = loadState();
  await killOrphanedTirion();
  const interrupted = state.issues.find(i => i.status === "in_progress");
  if (interrupted) {
    log("INFO", `Found interrupted issue ${interrupted.id} [${interrupted.rule ?? "?"}] at step ${interrupted.step ?? "?"}`);
    const head = await gitInRepo(["rev-parse", "HEAD"]).catch(() => "");
    const subject = head ? await gitInRepo(["log", "-1", "--format=%s"]).catch(() => "") : "";
    if (interrupted.headAtStart && head && head !== interrupted.headAtStart && interrupted.rule && subject.includes(interrupted.rule)) {
      // The fix was committed before the crash: count it, don't redo it.
      interrupted.step = "3/3 committed";
      markFixed(state, interrupted.id, head.slice(0, 7));
      checkpoint(state);
      log("FIX", `Fixed: ${interrupted.id} (${head.slice(0, 7)}) — commit was made before the crash, not redoing it`);
    } else {
      await discardUncommitted(); // half-made edits from the killed attempt; the issue is redone cleanly
      log("INFO", `Resuming interrupted issue: ${interrupted.id} — finished work is kept, this issue restarts from step 1/3`);
    }
  }

  // Capture baseline metrics on first run
  if (!state.metrics.before) {
    try {
      state.metrics.before = await getSonarMetrics();
      log("INFO", `Baseline metrics: ${JSON.stringify(state.metrics.before)}`);
      checkpoint(state);
    } catch (err) {
      log("WARN", `Could not get baseline metrics: ${err}`);
    }
  }

  // Initial SonarQube scan to populate the queue
  if (state.issues.filter(i => i.source === "sonarqube").length === 0) {
    await scanSonarBacklog(state);
    checkpoint(state);
  }

  await pushFixes(state); // push anything a crashed run committed but never pushed
  log("INFO", `Queue: ${state.issues.filter(i => i.status === "pending").length} pending issues`);
  log("INFO", "Entering main loop. Kill with Ctrl+C to checkpoint and exit.\n");

  setInterval(() => void publishIfDue(), 30_000).unref();

  let cycleCount = 0;

  while (running) {
    cycleCount++;
    const cycleStart = Date.now();
    log("INFO", `--- Cycle ${cycleCount} ---`);

    // HIGH PRIORITY: Check CI failures
    if (running) {
      await handleCIFailures(state);
    }

    // LOW PRIORITY: Fix next SonarQube issue
    if (running) {
      const hadWork = await fixNextSonarIssue(state);
      if (!hadWork) {
        // Try fetching more issues
        const added = await scanSonarBacklog(state);
        if (added === 0) {
          log("INFO", "No more issues to process. Waiting for CI failures...");
        }
      }
    }

    // Stats
    const fixed = state.issues.filter(i => i.status === "fixed").length;
    const skipped = state.issues.filter(i => i.status === "skipped").length;
    const resolved = state.issues.filter(i => i.status === "resolved").length;
    const pending = state.issues.filter(i => i.status === "pending").length;
    log("INFO", `Progress: ${fixed} fixed, ${skipped} skipped, ${resolved} already resolved, ${pending} pending | unflushed: ${state.unflushedFixes}`);
    if (!publishing) writeBasicReport(state); // keeps morning-report.md current, even after a hard crash
    await pushFixes(state);  // new fix commits go to the run's branch and draft PR

    // Sleep until next cycle
    if (running) {
      const elapsed = Date.now() - cycleStart;
      const sleepMs = Math.max(0, config.cycleIntervalMs - elapsed, quotaBackoffUntil - Date.now());
      log("INFO", `Sleeping ${Math.round(sleepMs / 1000)}s until next cycle...\n`);
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, sleepMs);
        // Allow interrupt during sleep
        const checkStop = setInterval(() => {
          if (!running) {
            clearTimeout(timer);
            clearInterval(checkStop);
            resolve();
          }
        }, 1000);
      });
    }
  }

  // Final report
  await generateReport(state);

  // Capture final metrics
  try {
    state.metrics.after = await getSonarMetrics();
    checkpoint(state);
  } catch {
    // ok
  }

  log("INFO", "=== NightShift On-Call Agent Stopped ===");
}

main().catch(err => {
  log("ERROR", `Fatal: ${err}`);
  if (state) checkpoint(state);
  process.exit(1);
});
