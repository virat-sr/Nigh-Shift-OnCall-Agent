/**
 * Omega tool definitions — these wrap our raw tool functions as Omega-compatible tools
 * so agents can call them during execution.
 *
 * All execute() fns return via json() to satisfy Omega's strict JsonValue typing.
 */
import { config } from "../config.js";
import { tool } from "@omega/core";
import { getSonarIssues, getSonarMetrics, checkQualityGate } from "./sonarqube.js";
import { invokeTirion } from "./tirion.js";
import { getFailedRuns, getRunLogs, createPR, gitInRepo } from "./github.js";
import { log } from "./logger.js";

/** Strip interface types → plain JsonValue via round-trip */
const json = (v: unknown) => JSON.parse(JSON.stringify(v));

// --- SonarQube tools ---

export const scanSonarIssues = tool({
  name: "scan_sonar_issues",
  description: "Fetch open bugs and code smells from SonarQube, sorted by severity. Returns a list of issues with file, line, rule, and message.",
  inputSchema: { page: "number" },
  execute: async ({ page }: { page: number }) => { const issues = await getSonarIssues(page); return json({ count: issues.length, issues }); },
});

export const getSonarQualityGate = tool({
  name: "get_quality_gate",
  description: "Check if SonarQube quality gate passes for the project.",
  inputSchema: {},
  execute: async () => json(await checkQualityGate()),
});

export const getProjectMetrics = tool({
  name: "get_project_metrics",
  description: "Get SonarQube project metrics: bugs, code smells, coverage, ratings.",
  inputSchema: {},
  execute: async () => json(await getSonarMetrics()),
});

// --- Tirion tools ---

/** Tirion calls made for the current issue; reset by the orchestrator before each issue. */
let tirionAttempts = 0;
export function resetTirionAttempts(): void { tirionAttempts = 0; }

export const fixWithTirion = tool({
  name: "fix_with_tirion",
  description: "Hand a coding task to Tirion to fix. Provide a clear description of what to fix, including the file path and the issue. Tirion will edit the code and validate via SonarQube.",
  inputSchema: { task: "string" },
  execute: async ({ task }: { task: string }) => {
    if (tirionAttempts >= config.maxTirionAttemptsPerIssue) {
      return json({ success: false, budgetExhausted: true, output: `Tirion attempt budget (${config.maxTirionAttemptsPerIssue}) for this issue is used up. Do not call fix_with_tirion again; report this issue as skipped.` });
    }
    tirionAttempts++;
    const result = await invokeTirion(task);
    return json({ success: result.success, exitCode: result.exitCode, output: result.output.slice(0, 2000) });
  },
});

// --- GitHub tools ---

export const checkCIStatus = tool({
  name: "check_ci_status",
  description: "Check GitHub Actions for failed workflow runs since the given ISO timestamp. Returns failed runs with their IDs and names.",
  inputSchema: { since: "string" },
  execute: async ({ since }: { since: string }) => {
    const runs = await getFailedRuns(since);
    return json({ failedCount: runs.length, runs });
  },
});

export const readCILogs = tool({
  name: "read_ci_logs",
  description: "Get the failure logs from a specific GitHub Actions run. Provide the run ID.",
  inputSchema: { runId: "number" },
  execute: async ({ runId }: { runId: number }) => {
    const logs = await getRunLogs(runId);
    return json({ logs: logs.slice(0, 5000) });
  },
});

export const openPullRequest = tool({
  name: "open_pull_request",
  description: "Create a GitHub pull request with the given title, body, and head branch.",
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string" },
      body: { type: "string" },
      head: { type: "string" },
    },
    required: ["title", "body", "head"],
  },
  execute: async ({ title, body, head }: { title: string; body: string; head: string }) => {
    const url = await createPR({ title, body, head });
    return json({ url });
  },
});

// --- Git tools ---

export const gitCommit = tool({
  name: "git_commit",
  description: "Stage all changes and commit in the target repo with the given message.",
  inputSchema: { message: "string" },
  execute: async ({ message }: { message: string }) => {
    await gitInRepo(["add", "-A"]);
    await gitInRepo(["commit", "-m", message]);
    const hash = await gitInRepo(["rev-parse", "--short", "HEAD"]);
    log("FIX", `Committed: ${hash} - ${message}`);
    return json({ hash, message });
  },
});

export const gitDiff = tool({
  name: "git_diff",
  description: "Show the current uncommitted changes in the target repo, line by line.",
  inputSchema: {},
  execute: async () => {
    const [files, diff] = await Promise.all([gitInRepo(["status", "--short"]), gitInRepo(["diff"])]);
    return json({ files: files || "No changes", diff: diff.slice(0, 8000), truncated: diff.length > 8000 });
  },
});
