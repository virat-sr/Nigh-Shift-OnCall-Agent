/**
 * Watcher Agent — monitors GitHub Actions CI for failed runs.
 * HIGH PRIORITY: This runs every cycle before anything else.
 */
import { agent } from "@omega/core";
import { checkCIStatus, readCILogs } from "../tools/omega-tools.js";
import { config } from "../config.js";

export const watcherAgent = agent({
  id: "watcher",
  name: "CI Watcher",
  instructions: `You are a CI failure monitor. Your job:
1. Check GitHub Actions for failed workflow runs since the last check.
2. For each failure, read the logs and extract the root cause.
3. Return a JSON array of failures with: runId, name, diagnosis (what broke and why), and suggestedFix (what Tirion should do).

If there are no failures, return an empty array.
If read_ci_logs says a run is already fixed, leave it out. If it gives a file, line and code, copy them into the diagnosis exactly. When several runs share one cause, report only the newest.
Be concise in your diagnosis — the fixer agent needs actionable context, not a novel.
Focus on: test failures, lint errors, build errors, type errors, quality gate failures.

The repo is: ${config.githubRepo}`,
  model: config.omegaModel,
  tools: [checkCIStatus, readCILogs],
});
