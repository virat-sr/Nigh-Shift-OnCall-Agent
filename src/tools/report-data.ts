import { readFileSync } from "node:fs";
import { config } from "../config.js";
import { gitInRepo } from "./github.js";
import { getSonarMetrics } from "./sonarqube.js";
import { successRate, type Issue, type RunState } from "./state.js";

/** Everything the Slack and email layouts show, computed from state, git and run.log (no LLM). */
export interface ReportData {
  repo: string;
  dateLabel: string;
  startedAt: string;
  activeMs: number;
  sessions: number;
  counts: { fixed: number; skipped: number; resolved: number; pending: number; attempted: number; successRate: number; ciFixed: number; ciSeen: number };
  fixed: Item[];
  skipped: Item[];
  pendingBySeverity: { severity: string; count: number }[];
  metrics: { label: string; before: string; now: string; better: boolean | null }[];
  prUrl?: string;
  sonarUrl?: string;
  branch?: string;
}
export interface Item { severity: string; rule: string; file: string; message: string; sha?: string; reason?: string }
/** Fixes of the same rule with the same message, shown as one row ("×9"). */
export interface Group { severity: string; rule: string; message: string; items: Item[] }

export function groupItems(items: Item[]): Group[] {
  const map = new Map<string, Group>();
  for (const i of items) {
    const k = `${i.rule}|${i.message}`;
    if (!map.has(k)) map.set(k, { severity: i.severity, rule: i.rule, message: i.message, items: [] });
    map.get(k)!.items.push(i);
  }
  return [...map.values()];
}

export const SEVERITIES = ["BLOCKER", "CRITICAL", "MAJOR", "MINOR", "INFO"];
const rank = (s: string) => { const i = SEVERITIES.indexOf(s); return i < 0 ? 9 : i; };
const RATING = ["", "A", "B", "C", "D", "E"];

/** Agent skip reasons are chatty markdown: keep one plain sentence. */
export function cleanReason(raw = ""): string {
  const plain = raw.replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim();
  const first = /^(.{20,180}?[.!?])(\s|$)/.exec(plain)?.[1] ?? plain;
  return first.length > 180 ? first.slice(0, 177) + "…" : first || "No reason recorded";
}

function sessionsSince(startedAt: string, running: boolean): { activeMs: number; sessions: number } {
  let text = "";
  try { text = readFileSync(config.logFile, "utf-8"); } catch { return { activeMs: 0, sessions: 0 }; }
  const since = Date.parse(startedAt) - 60_000;
  const s: { start: number; end: number }[] = [];
  for (const line of text.split("\n")) {
    if (line[0] !== "[") continue;
    const t = Date.parse(line.slice(1, 25));
    if (!Number.isFinite(t) || t < since) continue;
    if (/=== (NightShift On-Call|Nocturne) Agent Starting/.test(line)) s.push({ start: t, end: t });
    else if (s.length) s[s.length - 1].end = t;
  }
  if (running && s.length) s[s.length - 1].end = Date.now();
  return { activeMs: s.reduce((a, x) => a + x.end - x.start, 0), sessions: s.length };
}

const METRICS: { key: string; label: string; rating?: boolean }[] = [
  { key: "bugs", label: "Bugs" },
  { key: "vulnerabilities", label: "Vulnerabilities" },
  { key: "code_smells", label: "Code smells" },
  { key: "reliability_rating", label: "Reliability", rating: true },
  { key: "security_rating", label: "Security", rating: true },
  { key: "sqale_rating", label: "Maintainability", rating: true },
];

export async function buildReportData(state: RunState, opts: { running?: boolean } = {}): Promise<ReportData> {
  const by = (st: string) => state.issues.filter(i => i.status === st);
  const fixedIssues = by("fixed").sort((a, b) => rank(a.severity) - rank(b.severity));
  const skippedIssues = by("skipped").sort((a, b) => rank(a.severity) - rank(b.severity));
  const pending = state.issues.filter(i => i.status === "pending" || i.status === "in_progress");

  // Match fix commits to issues by rule ("fix(<rule>): …"), oldest first.
  // Newer fixes record their commit; only older ones need matching.
  const claimed = new Set(fixedIssues.map(i => i.commit).filter(Boolean));
  const commitsByRule = new Map<string, string[]>();
  try {
    const lines = (await gitInRepo(["log", "--reverse", "--format=%h %s", "origin/main..HEAD"])).split("\n");
    for (const l of lines) {
      const m = /^(\w+) fix\(([^)]+)\)/.exec(l);
      if (m && !claimed.has(m[1].slice(0, 7))) commitsByRule.set(m[2], [...(commitsByRule.get(m[2]) ?? []), m[1]]);
    }
  } catch { /* no git: items just have no sha */ }
  const item = (i: Issue): Item => ({
    severity: i.severity, rule: i.rule ?? "ci-failure", file: i.file ? `${i.file}${i.line ? `:${i.line}` : ""}` : "",
    message: i.message.replace(/\s+/g, " ").slice(0, 140),
  });
  const fixed = [...fixedIssues].sort((a, b) => (a.fixedAt ?? "").localeCompare(b.fixedAt ?? ""))
    .map(i => ({ ...item(i), sha: i.commit ?? (i.rule ? commitsByRule.get(i.rule)?.shift() : undefined), _i: i }))
    .sort((a, b) => rank(a.severity) - rank(b.severity))
    .map(({ _i, ...rest }) => rest);
  const skipped = skippedIssues.map(i => ({ ...item(i), reason: cleanReason(i.skipReason) }));

  const before = state.metrics.before ?? {};
  let now: Record<string, string | number> = state.metrics.after ?? {};
  try { now = await getSonarMetrics(); } catch { /* keep what we have */ }
  const fmt = (v: unknown, rating?: boolean) =>
    v === undefined || v === null || v === "" ? "–" : rating ? (RATING[Math.round(Number(v))] ?? String(v)) : String(v);
  const metrics = METRICS.filter(m => m.key in before || m.key in now).map(m => {
    const b = Number(before[m.key]), n = Number(now[m.key]);
    return { label: m.label, before: fmt(before[m.key], m.rating), now: fmt(now[m.key], m.rating),
      better: Number.isFinite(b) && Number.isFinite(n) && b !== n ? n < b : null };
  });

  const ci = state.issues.filter(i => i.source === "ci_failure");
  const attempted = fixed.length + skipped.length;
  const { activeMs, sessions } = sessionsSince(state.startedAt, opts.running ?? true);
  return {
    repo: config.githubRepo,
    dateLabel: new Date().toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" }),
    startedAt: state.startedAt,
    activeMs, sessions,
    counts: {
      fixed: fixed.length, skipped: skipped.length, resolved: by("resolved").length, pending: pending.length, attempted,
      successRate: successRate(fixed.length, skipped.length),
      ciFixed: ci.filter(i => i.status === "fixed").length, ciSeen: ci.length,
    },
    fixed, skipped,
    pendingBySeverity: SEVERITIES.map(s => ({ severity: s, count: pending.filter(i => i.severity === s).length })).filter(x => x.count),
    metrics,
    prUrl: state.prUrl,
    branch: state.branch,
    sonarUrl: config.sonarProject ? `${config.sonarBaseUrl}/project/overview?id=${encodeURIComponent(config.sonarProject)}` : undefined,
  };
}

export const fmtDuration = (ms: number) => {
  const m = Math.round(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};
