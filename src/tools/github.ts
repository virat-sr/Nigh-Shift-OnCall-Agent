import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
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
function gh(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(GH_BIN, args, { timeout: 30_000, env: childEnv }, (err, stdout, stderr) => {
      if (err) {
        log("ERROR", `gh ${args.join(" ")}: ${stderr || err.message}`);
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

/** Get logs from a specific workflow run */
export async function getRunLogs(runId: number): Promise<string> {
  try {
    // gh run view gives a summary with failure details
    return await gh([
      "run", "view", String(runId),
      "--repo", config.githubRepo,
      "--log-failed",
    ]);
  } catch (e) {
    // Fallback to basic view
    try {
      return await gh([
        "run", "view", String(runId),
        "--repo", config.githubRepo,
      ]);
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
