import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { config } from "../config.js";
import { log } from "./logger.js";

// --- Types ---

export type IssueStatus = "pending" | "in_progress" | "fixed" | "skipped";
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
  prNumber?: number;
}

export interface RunState {
  runId: string;
  startedAt: string;
  lastCheckpoint: string;
  targetRepo: string;
  issues: Issue[];
  ciCheckedAt?: string;  // last time we checked CI
  unflushedFixes: number; // fixes not yet in a PR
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
    log("INFO", `Resumed state: ${state.issues.filter(i => i.status === "fixed").length} fixed, ${state.issues.filter(i => i.status === "pending").length} pending`);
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

export function getNextPending(state: RunState): Issue | undefined {
  return state.issues.find(i => i.status === "pending");
}

export function addIssues(state: RunState, issues: Issue[]): number {
  const existingIds = new Set(state.issues.map(i => i.id));
  const newOnes = issues.filter(i => !existingIds.has(i.id));
  state.issues.push(...newOnes);
  return newOnes.length;
}

export function markFixed(state: RunState, id: string): void {
  const issue = state.issues.find(i => i.id === id);
  if (issue) {
    issue.status = "fixed";
    issue.fixedAt = new Date().toISOString();
    state.unflushedFixes++;
  }
}

export function markSkipped(state: RunState, id: string, reason: string): void {
  const issue = state.issues.find(i => i.id === id);
  if (issue) {
    issue.status = "skipped";
    issue.skipReason = reason;
  }
}
