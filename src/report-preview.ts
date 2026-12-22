/** `npm run report:preview`: write the email HTML and Slack Block Kit JSON to runs/preview/ without sending anything. */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { config } from "./config.js";
import type { RunState } from "./tools/state.js";
import { buildReportData } from "./tools/report-data.js";
import { emailHtml, slackBlocks } from "./tools/notify.js";

const state = JSON.parse(readFileSync(config.stateFile, "utf-8")) as RunState;
const d = await buildReportData(state);
mkdirSync("runs/preview", { recursive: true });
writeFileSync("runs/preview/email.html", emailHtml(d));
writeFileSync("runs/preview/slack.json", JSON.stringify({ blocks: slackBlocks(d).blocks }, null, 2));
console.log("Wrote runs/preview/email.html and runs/preview/slack.json (paste the JSON into Slack's Block Kit Builder)");
