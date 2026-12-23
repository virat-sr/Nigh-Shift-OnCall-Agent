import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { config } from "../config.js";
import { log } from "./logger.js";

// --- Types ---

export type IssueStatus = "pending" | "in_progress" | "fixed" | "skipped" | "resolved"; // resolved: an earlier fix already covered it
export type IssueSource = "sonarqube" | "ci_failure" | "github_issue";

export interface Issue {
  id: string;
  source: IssueSource;
  rule?: string;        // SonarQube rule key
  file?: string;
  line?: number;
  message: string;
  severity: string;     // BLOCKER | CRITICAL | MAJOR | MINOR | INFO
  status: IssueStatus;
  fixedAt?: string;
  skipReason?: string;
  commit?: string;      // commit that fixed it (or, when resolved, the earlier one that covered it)
  solo?: boolean;       // a grouped fix including this issue failed: next time, try it alone
  prNumber?: number;
  headAtStart?: string; // target repo HEAD when work began; a newer commit after a crash means it finished
  step?: string;        // last saved step, e.g. "2/3 Tirion fixing"
}

export interface RunState {
  runId: string;
  startedAt: string;
  lastCheckpoint: string;
  targetRepo: string;
  issues: Issue[];
  ciCheckedAt?: string;  // last time we checked CI
  unflushedFixes: number; // fixes not yet in a PR
  branch?: string;         // remote branch this run pushes fixes to
  lastPushedSha?: string;  // target repo HEAD last pushed to that branch
  prUrl?: string;          // draft PR for this run
  reportPublishedOn?: string; // YYYY-MM-DD of the last scheduled report publish
  metrics: {
    before: Record<string, string | number> | null;
    after: Record<string, string | number> | null;
  };
}

// --- State operations ---

export function loadState(): RunState {
  try {
    const raw = readFileSync(config.stateFile, "utf-8");
    const state = JSON.parse(raw) as RunState;
    log("INFO", `Resumed state: ${state.issues.filter(i => i.status === "fixed").length} fixed, ${state.issues.filter(i => i.status === "pending").length} pending, ${state.issues.filter(i => i.status === "in_progress").length} interrupted (last checkpoint ${state.lastCheckpoint})`);
    return state;
  } catch {
    // No state file = fresh run
    const state: RunState = {
      runId: `nightshift-${Date.now()}`,
      startedAt: new Date().toISOString(),
      lastCheckpoint: new Date().toISOString(),
      targetRepo: config.githubRepo,
      issues: [],
      unflushedFixes: 0,
      metrics: { before: null, after: null },
    };
    log("INFO", `Fresh run started: ${state.runId}`);
    return state;
  }
}

export function checkpoint(state: RunState): void {
  state.lastCheckpoint = new Date().toISOString();
  const tmp = config.stateFile + ".tmp";
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, config.stateFile);
}

const SEVERITY_RANK: Record<string, number> = { BLOCKER: 0, CRITICAL: 1, MAJOR: 2, MINOR: 3, INFO: 4 };

/**
 * Next backlog issue to work on (CI failures are handled in their own step). In "diverse" mode (default) an
 * issue whose rule hasn't been attempted yet beats one whose rule has, so a night covers many
 * kinds of problems instead of 100 copies of one rule; ties go to severity, then backlog order.
 * "severity" mode is plain severity order. An issue left "in_progress" by a crash is retried.
 */
export function getNextPending(state: RunState): Issue | undefined {
  const open = state.issues.filter(i => i.status === "pending" || i.status === "in_progress");
  if (open.length === 0) return undefined;

  const attempted = new Set(state.issues.filter(i => i.status === "fixed" || i.status === "skipped").map(i => i.rule));
  const diverse = config.issueOrder !== "severity";
  const order = new Map(state.issues.map((i, idx) => [i.id, idx]));
  return [...open].sort((a, b) =>
    Number(b.status === "in_progress") - Number(a.status === "in_progress") // interrupted work first
    || Number(a.solo ?? false) - Number(b.solo ?? false) // retries after a failed group go last
    || (diverse ? Number(attempted.has(a.rule)) - Number(attempted.has(b.rule)) : 0)
    || (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9)
    || order.get(a.id)! - order.get(b.id)!
  )[0];
}

export function addIssues(state: RunState, issues: Issue[]): number {
  const existingIds = new Set(state.issues.map(i => i.id));
  const newOnes = issues.filter(i => !existingIds.has(i.id));
  state.issues.push(...newOnes);
  return newOnes.length;
}

export function markFixed(state: RunState, id: string, commit?: string): void {
  const issue = state.issues.find(i => i.id === id);
  if (issue) {
    issue.status = "fixed";
    issue.fixedAt = new Date().toISOString();
    if (commit) issue.commit = commit;
    state.unflushedFixes++;
  }
}

/** An earlier commit already covers this issue: not a new fix, and not a failure either. */
export function markResolved(state: RunState, id: string, commit: string): void {
  const issue = state.issues.find(i => i.id === id);
  if (issue) {
    issue.status = "resolved";
    issue.commit = commit;
    delete issue.skipReason;
  }
}

/** Share of real attempts that ended in a fix. Resolved issues were never attempted, so they don't count. */
export function successRate(fixed: number, skipped: number): number {
  return fixed + skipped ? Math.round((fixed / (fixed + skipped)) * 100) : 0;
}

export function markSkipped(state: RunState, id: string, reason: string): void {
  const issue = state.issues.find(i => i.id === id);
  if (issue) {
    issue.status = "skipped";
    issue.skipReason = reason;
  }
}
