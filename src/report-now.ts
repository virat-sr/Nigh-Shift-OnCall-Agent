/**
 * `npm run report`            write morning-report.md from state.json (doesn't touch a running agent)
 * `npm run report -- --publish`  also push the fixes to the run's branch, open the draft PR if needed,
 *                              post the report there and save a dated copy under runs/
 */
import { readFileSync } from "node:fs";
import { config } from "./config.js";
import { generateReport } from "./report.js";
import { publishReport, setPersist } from "./tools/publish.js";
import type { RunState } from "./tools/state.js";

const state = JSON.parse(readFileSync(config.stateFile, "utf-8")) as RunState;
if (process.argv.includes("--publish")) {
  // Uses a copy of the state: a running agent owns state.json and would overwrite our changes.
  setPersist(() => {});
  await publishReport(state, "manual");
  console.log(state.prUrl ? `Published: ${state.prUrl}` : "Report saved under runs/ (no PR yet)");
} else {
  await generateReport(state);
  console.log("Wrote morning-report.md");
}
