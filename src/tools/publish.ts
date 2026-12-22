import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { config } from "../config.js";
import { log } from "./logger.js";
import { gitInRepo, createPR } from "./github.js";
import { checkpoint, type RunState } from "./state.js";

/** How publish saves state; `npm run report -- --publish` turns it off so it never clobbers a running agent's state.json. */
let persist: (s: RunState) => void = checkpoint;
export function setPersist(fn: (s: RunState) => void): void { persist = fn; }
import { generateReport } from "../report.js";
import { notifyReport } from "./notify.js";

const localDate = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function ghBin(): string {
  const found = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh"].find(p => existsSync(p));
  if (!found) throw new Error("gh not found");
  return found;
}
function gh(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(ghBin(), args, { timeout: 60_000, env: process.env }, (err, stdout, stderr) =>
      err ? reject(new Error(stderr || err.message)) : resolve(stdout.trim()));
  });
}

/** Branch for this run, fixed when the run first pushes (e.g. nightshift/2026-12-22). */
function branchFor(state: RunState): string {
  if (!state.branch) state.branch = `${config.branchPrefix}${localDate(new Date(state.startedAt))}`;
  return state.branch;
}

/**
 * Push local fix commits to the run's branch (never main) and make sure a draft PR exists.
 * Safe to call any time: it does nothing when there is nothing new, and a failure only logs,
 * because the commits stay safe locally and the next call retries.
 */
export async function pushFixes(state: RunState): Promise<void> {
  if (!config.pushBranch) return;
  try {
    const head = await gitInRepo(["rev-parse", "HEAD"]);
    const ahead = Number(await gitInRepo(["rev-list", "--count", "origin/main..HEAD"]));
    if (ahead === 0 || head === state.lastPushedSha) return;
    const branch = branchFor(state);
    await gitInRepo(["push", "origin", `HEAD:refs/heads/${branch}`]);
    state.lastPushedSha = head;
    persist(state);
    log("INFO", `Pushed ${ahead} fix commit(s) to ${branch}`);
    await ensurePR(state);
  } catch (err) {
    log("WARN", `Push to branch failed (fixes stay committed locally, retrying next cycle): ${String(err).slice(0, 200)}`);
  }
}

async function ensurePR(state: RunState): Promise<void> {
  if (state.prUrl) return;
  const branch = branchFor(state);
  const existing = await gh(["pr", "list", "--repo", config.githubRepo, "--head", branch, "--state", "open", "--json", "url", "--jq", ".[0].url"]).catch(() => "");
  if (existing) { state.prUrl = existing; persist(state); return; }
  const url = await createPR({
    title: `fix: NightShift overnight code-quality fixes (${branch.slice(config.branchPrefix.length)})`, // conventional-commit title; repos often validate PR titles
    head: branch,
    body: [
      "Fixes made overnight by **NightShift On-Call**: Omega agents plan and review, Tirion makes each change, one commit per SonarQube issue or CI failure.",
      "",
      "This is a **draft**: review the commits and drop any you don't want before merging. The morning report is posted as a comment.",
    ].join("\n"),
  });
  await gh(["pr", "ready", url, "--undo"]).catch(() => { /* already a draft or drafts unsupported */ });
  state.prUrl = url;
  persist(state);
}

/** Generate the full report, save a dated copy under runs/, and post it on the run's PR. */
export async function publishReport(state: RunState, why: string): Promise<void> {
  log("INFO", `Publishing morning report (${why})...`);
  await pushFixes(state);
  await generateReport(state);
  const { readFileSync } = await import("node:fs");
  const report = readFileSync("morning-report.md", "utf-8");
  mkdirSync("runs", { recursive: true });
  const file = `runs/morning-report-${localDate()}.md`;
  writeFileSync(file, report);
  if (state.prUrl) {
    try {
      // REST, not `gh pr comment`: the GraphQL path needs read:org, which repo-scoped tokens lack
      const prNumber = state.prUrl.split("/").pop();
      await gh(["api", "-X", "POST", `repos/${config.githubRepo}/issues/${prNumber}/comments`, "-F", "body=@morning-report.md", "--jq", ".html_url"]);
      log("INFO", `Morning report posted on ${state.prUrl} (copy in ${file})`);
    } catch (err) {
      log("WARN", `Could not post report on the PR: ${String(err).slice(0, 200)} (copy in ${file})`);
    }
  } else {
    log("INFO", `Morning report saved to ${file} (no PR yet to post it on)`);
  }
  await notifyReport(state, report);
  state.reportPublishedOn = localDate();
  persist(state);
}

/** True once per day after REPORT_AT local time. */
export function reportIsDue(state: RunState, now = new Date()): boolean {
  if (!config.reportAt || config.reportAt === "off") return false;
  const [h, m] = config.reportAt.split(":").map(Number);
  const due = new Date(now); due.setHours(h, m || 0, 0, 0);
  return now >= due && state.reportPublishedOn !== localDate(now) && new Date(state.startedAt) < due;
}
