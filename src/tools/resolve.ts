import { config } from "../config.js";
import { log } from "./logger.js";
import { gitInRepo } from "./github.js";
import { markResolved, type Issue, type RunState } from "./state.js";

/**
 * SonarQube scans main, but fixes land on the run's branch, so it keeps listing issues that an
 * earlier commit already fixed. Git tells us which: the flagged line of origin/main has changed.
 */

/** Lines of origin/main that `git diff -U0 origin/main..HEAD` output replaces or removes. */
export function parseChangedLines(diff: string): Set<number> {
  const lines = new Set<number>();
  for (const m of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? /gm)) {
    const start = Number(m[1]), count = m[2] === undefined ? 1 : Number(m[2]);
    for (let n = start; n < start + count; n++) lines.add(n);
  }
  return lines;
}

export async function changedLines(file: string): Promise<Set<number>> {
  return parseChangedLines(await gitInRepo(["diff", "-U0", "origin/main..HEAD", "--", file]));
}

/** Newest commit on the branch that touched `file` for `rule`. */
async function commitFor(file: string, rule: string): Promise<string | undefined> {
  const out = await gitInRepo(["log", "--format=%h %s", "origin/main..HEAD", "--", file]);
  return out.split("\n").find(l => l.includes(` fix(${rule})`))?.split(" ")[0];
}

/** Skips a human reversed stay skipped: the agent got those wrong. */
const canResolve = (i: Issue) =>
  i.status === "pending" || (i.status === "skipped" && !i.skipReason?.startsWith("Reverted in human review"));

/** Mark open or skipped issues whose line an earlier fix for the same rule already changed. No model call. */
export async function sweepResolved(state: RunState): Promise<number> {
  let count = 0;
  try {
    const touched = new Set((await gitInRepo(["diff", "--name-only", "origin/main..HEAD"])).split("\n"));
    const candidates = state.issues.filter(i => i.rule && i.file && i.line && touched.has(i.file) && canResolve(i));
    for (const file of new Set(candidates.map(i => i.file!))) {
      const lines = await changedLines(file);
      for (const issue of candidates.filter(i => i.file === file && lines.has(i.line!))) {
        const sha = await commitFor(file, issue.rule!);
        if (!sha) continue;
        const wasSkipped = issue.status === "skipped";
        markResolved(state, issue.id, sha);
        log("INFO", `Already resolved: ${issue.id} by ${sha}${wasSkipped ? " (was skipped)" : ""}`);
        count++;
      }
    }
  } catch (err) {
    log("WARN", `Could not check for already resolved issues: ${err}`);
  }
  return count;
}

/** The issue plus other pending ones with the same rule in the same file, fixed as one job. */
export function groupFor(state: RunState, lead: Issue): Issue[] {
  if (!lead.rule || !lead.file || lead.solo) return [lead];
  const same = state.issues.filter(i => i !== lead && i.status === "pending" && !i.solo && i.rule === lead.rule && i.file === lead.file);
  return [lead, ...same].slice(0, config.maxIssuesPerFix);
}

/** "line 45: `if [ -z "$x" ]`" for each issue; the code matters because earlier fixes shift line numbers. */
export async function describeLines(issues: Issue[]): Promise<string> {
  const text = new Map<number, string>();
  try {
    const file = issues[0].file!;
    for (const l of (await gitInRepo(["grep", "-n", "", "origin/main", "--", file])).split("\n")) {
      const m = /^(\d+):(.*)$/.exec(l.slice(`origin/main:${file}:`.length));
      if (m) text.set(Number(m[1]), m[2].trim().slice(0, 160));
    }
  } catch { /* very large or missing file: line numbers alone */ }
  return issues.map(i => `- line ${i.line ?? "?"}${text.get(i.line!) ? `: \`${text.get(i.line!)}\`` : ""}`).join("\n");
}
