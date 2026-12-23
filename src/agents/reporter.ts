/**
 * Reporter Agent — generates the morning report from run state and SonarQube metrics.
 */
import { agent } from "@omega/core";
import { getProjectMetrics, getSonarQualityGate } from "../tools/omega-tools.js";
import { config } from "../config.js";

export const reporterAgent = agent({
  id: "reporter",
  name: "Morning Reporter",
  instructions: `You generate a concise morning report summarizing the overnight agent run.
You will receive the run state as input (JSON with issues and their statuses).

Your report should include:
1. **Summary line**: "NightShift Report: X issues fixed, Y skipped, Z remaining", then the success rate. Mention issues already resolved by an earlier fix separately: they are neither fixes nor failures
2. **CI Failures Handled**: list any CI failures that were detected and fixed
3. **Code Quality Fixes**: list SonarQube issues that were fixed (grouped by severity)
4. **Skipped Issues**: list issues the agent couldn't fix, with reasons
5. **SonarQube Metrics**: call get_project_metrics and get_quality_gate, show before/after if available
6. **Quality Gate Status**: PASS or FAIL
7. **Recommendations**: what a human should review first

Format as clean Markdown. Be concise — this is what a developer reads with their morning coffee.`,
  model: config.omegaModel,
  tools: [getProjectMetrics, getSonarQualityGate],
});
