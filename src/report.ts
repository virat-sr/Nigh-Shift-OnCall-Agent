import { writeFileSync } from "node:fs";
import { runAgentWithFallback } from "./tools/run-agent.js";
import { reporterAgent } from "./agents/reporter.js";
import { log } from "./tools/logger.js";
import { successRate, type RunState } from "./tools/state.js";

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((p: { text?: string }) => p.text ?? "").join("");
  return String(content ?? "");
}

/** Plain report built straight from state: instant, no model call. Written every cycle and on shutdown. */
export function writeBasicReport(state: RunState): void {
  const fixed = state.issues.filter(i => i.status === "fixed");
  const skipped = state.issues.filter(i => i.status === "skipped");
  const pending = state.issues.filter(i => i.status === "pending");
  const ciFixed = fixed.filter(i => i.source === "ci_failure");
  const sonarFixed = fixed.filter(i => i.source === "sonarqube");
  const report = `# NightShift Morning Report (live summary)

**Run:** ${state.runId}
**Duration:** ${state.startedAt} → ${new Date().toISOString()}

## Summary
- **Fixed:** ${fixed.length} issues
- **Skipped:** ${skipped.length} issues
- **Already resolved by an earlier fix:** ${state.issues.filter(i => i.status === "resolved").length} issues
- **Remaining:** ${pending.length} issues

### CI Failures Handled: ${ciFixed.length}
${ciFixed.map(i => `- ✅ ${i.message.slice(0, 80)}`).join("\n") || "None"}

### Code Quality Fixes: ${sonarFixed.length}
${sonarFixed.map(i => `- ✅ [${i.severity}] ${i.rule}: ${i.message.slice(0, 60)}`).join("\n") || "None"}

### Skipped (needs human attention): ${skipped.length}
${skipped.map(i => `- ⚠️ [${i.severity}] ${i.message.slice(0, 60)} — ${i.skipReason?.slice(0, 40) ?? "unknown"}`).join("\n") || "None"}
`;
  writeFileSync("morning-report.md", report);
}

/** Full report written by the Omega reporter agent; falls back to the basic report. */
export async function generateReport(state: RunState): Promise<void> {
  log("INFO", "Generating morning report...");

  const fixed = state.issues.filter(i => i.status === "fixed");
  const skipped = state.issues.filter(i => i.status === "skipped");
  const pending = state.issues.filter(i => i.status === "pending");
  const ciFixed = fixed.filter(i => i.source === "ci_failure");
  const sonarFixed = fixed.filter(i => i.source === "sonarqube");

  const stateJson = JSON.stringify({
    runId: state.runId,
    duration: `${state.startedAt} → ${new Date().toISOString()}`,
    summary: { total: state.issues.length, fixed: fixed.length, skipped: skipped.length, pending: pending.length },
    ciFailuresFixed: ciFixed.length,
    sonarIssuesFixed: sonarFixed.length,
    metricsBefore: state.metrics.before,
    metricsNote: "Fixes are pushed to a draft PR branch. These metrics are for main, so they stay the same until the PR is merged; that is expected. Do not say the fixes are unpushed.",
    fixedIssues: fixed.map(i => ({ rule: i.rule, severity: i.severity, file: i.file, line: i.line, message: i.message.slice(0, 120), fixedAt: i.fixedAt })),
    alreadyResolvedCount: state.issues.filter(i => i.status === "resolved").length,
    successRatePercent: successRate(fixed.length, skipped.length),
    skippedIssues: skipped.map(i => ({ rule: i.rule, severity: i.severity, file: i.file, reason: (i.skipReason ?? "unknown").slice(0, 200) })),
    rulesAttempted: [...new Set([...fixed, ...skipped].map(i => i.rule))].length,
    pendingBySeverity: pending.reduce<Record<string, number>>((acc, i) => { acc[i.severity] = (acc[i.severity] ?? 0) + 1; return acc; }, {}),
  }, null, 2);

  try {
    const result = await runAgentWithFallback(reporterAgent, stateJson);
    const report = textOf(result.content) || "Report generation failed.";
    writeFileSync("morning-report.md", report);
    log("INFO", "Morning report written to morning-report.md");
  } catch (err) {
    writeBasicReport(state);
    log("WARN", `Reporter agent failed (${err}), kept the basic report`);
  }
}
