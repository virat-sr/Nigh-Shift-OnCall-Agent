/**
 * `npm run report`            write morning-report.md from state.json (doesn't touch a running agent)
 * `npm run report -- --test-notify`  send the current morning-report.md to Slack/email (check your settings)
 * `npm run report -- --publish`  also push the fixes to the run's branch, open the draft PR if needed,
 *                              post the report there and save a dated copy under runs/
 */
import { readFileSync } from "node:fs";
import { config } from "./config.js";
import { generateReport } from "./report.js";
import { publishReport, setPersist } from "./tools/publish.js";
import { notifyReport, channels } from "./tools/notify.js";
import type { RunState } from "./tools/state.js";

const state = JSON.parse(readFileSync(config.stateFile, "utf-8")) as RunState;
if (process.argv.includes("--test-notify")) {
  if (!channels().length) { console.log("No Slack (SLACK_BOT_TOKEN + SLACK_CHANNEL, or SLACK_WEBHOOK_URL) or email (SMTP_HOST + MAIL_TO) settings in .env"); process.exit(1); }
  const sent = await notifyReport(readFileSync("morning-report.md", "utf-8"), state.prUrl);
  console.log(sent.length ? `Sent via ${sent.join(" and ")}` : "Sending failed: see run.log");
} else if (process.argv.includes("--publish")) {
  // Uses a copy of the state: a running agent owns state.json and would overwrite our changes.
  setPersist(() => {});
  await publishReport(state, "manual");
  console.log(state.prUrl ? `Published: ${state.prUrl}` : "Report saved under runs/ (no PR yet)");
} else {
  await generateReport(state);
  console.log("Wrote morning-report.md");
}
