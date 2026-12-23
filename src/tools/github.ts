import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { LineCounter, parseDocument } from "yaml";
import { config } from "../config.js";
import { log } from "./logger.js";

// Child processes get a fixed PATH (no user-writable dirs) but keep the rest of the
// environment: gh needs GH_TOKEN and git needs HOME for its config and credentials.
const FIXED_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];
const FIXED_PATH = FIXED_DIRS.join(":");
const childEnv = { ...process.env, PATH: FIXED_PATH };

/** Absolute path to a CLI from the fixed directories, so it is never looked up via a user-controlled PATH. */
function resolveBin(name: string): string {
  const found = FIXED_DIRS.map(d => `${d}/${name}`).find(p => existsSync(p));
  if (!found) throw new Error(`${name} not found in ${FIXED_PATH}`);
  return found;
}
const GH_BIN = resolveBin("gh");
const GIT_BIN = resolveBin("git");

/** Run a gh CLI command and return stdout */
function gh(args: string[], quiet = false): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(GH_BIN, args, { timeout: 30_000, env: childEnv, maxBuffer: 50 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        if (!quiet) log("ERROR", `gh ${args.join(" ")}: ${stderr || err.message}`);
        reject(new Error(stderr || err.message));
        return;
      }
      resolve(stdout.trim());
    });
  });
}

export interface CIRun {
  id: number;
  name: string;
  status: string;
  conclusion: string;
  headBranch: string;
  createdAt: string;
  url: string;
}

/** Get failed CI workflow runs since a given ISO timestamp */
export async function getFailedRuns(since?: string): Promise<CIRun[]> {
  try {
    const raw = await gh([
      "run", "list",
      "--repo", config.githubRepo,
      "--status", "failure",
      "--json", "databaseId,name,status,conclusion,headBranch,createdAt,url",
      "--limit", "10",
    ]);
    const runs = JSON.parse(raw) as Array<{
      databaseId: number; name: string; status: string;
      conclusion: string; headBranch: string; createdAt: string; url: string;
    }>;

    const filtered = since
      ? runs.filter(r => new Date(r.createdAt) > new Date(since))
      : runs;

    return filtered.map(r => ({
      id: r.databaseId,
      name: r.name,
      status: r.status,
      conclusion: r.conclusion,
      headBranch: r.headBranch,
      createdAt: r.createdAt,
      url: r.url,
    }));
  } catch {
    return [];
  }
}

/** YAML errors in one workflow file, as "path line N: message" plus the offending line. */
export function yamlErrors(path: string, text: string): string[] {
  const lineCounter = new LineCounter();
  return parseDocument(text, { lineCounter, prettyErrors: false }).errors.map(e => {
    const { line } = lineCounter.linePos(e.pos[0]);
    return `${path} line ${line}: ${e.message}\n    ${text.split("\n")[line - 1]?.trim() ?? ""}`;
  });
}

/** Check every workflow file as it was at `ref` in the target repo. */
async function workflowErrors(ref: string): Promise<string[]> {
  const files = (await gitInRepo(["ls-tree", "-r", "--name-only", ref, "--", ".github/workflows", ".github/actions"]))
    .split("\n").filter(f => /\.ya?ml$/.test(f));
  const found = await Promise.all(files.map(async f => yamlErrors(f, await gitInRepo(["show", `${ref}:${f}`]))));
  return found.flat();
}

/** A run with no jobs has no log: GitHub rejected the workflow before starting it. Find out why. */
async function explainStartupFailure(sha: string): Promise<string> {
  const intro = "No job started, so there is no log: GitHub could not load a workflow file (it may be one that the failed workflow calls).";
  const then = await workflowErrors(sha);
  if (!then.length) return `${intro} Every workflow file is valid YAML at ${sha.slice(0, 7)}, so check the inputs, permissions and called workflows instead.`;
  const now = await workflowErrors("HEAD");
  if (!now.length) return `${intro} The cause was:\n${then.join("\n")}\nThis is ALREADY FIXED on the current branch. Do not report this run as a failure.`;
  return `${intro} Exact cause, still present:\n${now.join("\n")}\nInclude this file, line and code in the diagnosis.`;
}

/** Keep what explains a failure: the lines leading up to each ##[error], not the setup noise at the top. */
export function errorExcerpt(raw: string, max = 5000): string {
  const lines = raw.split("\n").map(l => l.replace(/\x1b\[[0-9;]*m/g, "").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z /, ""));
  const errors = lines.flatMap((l, n) => l.includes("##[error]") ? [n] : []);
  if (!errors.length) return lines.join("\n").slice(-max);
  const keep = new Set<number>();
  for (const context of [0, 5, 15, 30]) { // widen the context for as long as it fits
    const next = new Set(errors.flatMap(n => Array.from({ length: context + 1 }, (_, k) => n - k)).filter(n => n >= 0));
    if ([...next].reduce((sum, n) => sum + lines[n].length + 1, 0) > max) break;
    next.forEach(n => keep.add(n));
  }
  return (keep.size ? [...keep].sort((x, y) => x - y).map(n => lines[n]) : errors.map(n => lines[n])).join("\n").slice(0, max);
}

/** Why a workflow run failed: the relevant part of its log, or the cause when no job ever started. */
export async function getRunLogs(runId: number): Promise<string> {
  const repo = config.githubRepo;
  try {
    const [sha, jobs] = await Promise.all([
      gh(["api", `repos/${repo}/actions/runs/${runId}`, "--jq", ".head_sha"]),
      gh(["api", `repos/${repo}/actions/runs/${runId}/jobs`, "--jq", ".total_count"]),
    ]);
    if (jobs === "0") {
      log("INFO", `CI run ${runId} never started a job: checking the workflow files instead of its log`);
      return await explainStartupFailure(sha);
    }
    return errorExcerpt(await gh(["run", "view", String(runId), "--repo", repo, "--log-failed"], true));
  } catch {
    try {
      return await gh(["run", "view", String(runId), "--repo", repo]);
    } catch {
      return `Could not fetch logs for run ${runId}`;
    }
  }
}

/** Create a pull request */
export async function createPR(opts: {
  title: string;
  body: string;
  head: string;
  base?: string;
  labels?: string[];
}): Promise<string> {
  const args = [
    "pr", "create",
    "--repo", config.githubRepo,
    "--title", opts.title,
    "--body", opts.body,
    "--head", opts.head,
    "--base", opts.base ?? "main",
  ];
  if (opts.labels?.length) {
    args.push("--label", opts.labels.join(","));
  }
  const url = await gh(args);
  log("INFO", `PR created: ${url}`);
  return url;
}

/** Git operations on the target repo */
export function gitInRepo(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(GIT_BIN, ["-C", config.targetRepoPath, ...args], {
      timeout: 30_000,
      env: childEnv,
    }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(stderr || err.message));
        return;
      }
      resolve(stdout.trim());
    });
  });
}
