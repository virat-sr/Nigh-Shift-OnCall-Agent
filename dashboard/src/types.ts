export type IssueStatus = "pending" | "in_progress" | "fixed" | "skipped" | "resolved";

export interface Issue {
  id: string;
  source: "sonarqube" | "ci_failure" | "github_issue";
  rule?: string;
  file?: string;
  line?: number;
  message: string;
  severity: string;
  status: IssueStatus;
  fixedAt?: string;
  skipReason?: string;
  commit?: string;
  prNumber?: number;
}

export type Metrics = Record<string, number | string>;

export interface RunState {
  runId: string;
  startedAt: string;
  lastCheckpoint: string;
  targetRepo: string;
  issues: Issue[];
  ciCheckedAt?: string;
  unflushedFixes: number;
  metrics: { before: Metrics | null; after: Metrics | null };
  branch?: string;
  lastPushedSha?: string;
  prUrl?: string;
}

export interface Commit {
  sha: string;
  short: string;
  author: string;
  date: string;
  subject: string;
  files: number;
  insertions: number;
  deletions: number;
}

export interface Overview {
  state: RunState | null;
  process: { running: boolean; pid: number | null };
  commits: Commit[];
  stats: RunStats | null;
  sonarNow: Metrics | null;
  config: {
    githubRepo: string;
    sonarProject: string;
    sonarBaseUrl: string;
    model: string;
    tirionModel: string;
    cycleIntervalMs: number;
    maxFixesPerPr: number;
    excludePaths: string;
  };
  serverTime: string;
}

export interface LogEntry {
  i: number;
  ts: string | null;
  level: string;
  msg: string;
}

export const SEVERITIES = ["BLOCKER", "CRITICAL", "MAJOR", "MINOR", "INFO"] as const;

export const STATUS_META: Record<IssueStatus, { label: string; icon: string; cls: string }> = {
  fixed: { label: "Fixed", icon: "✓", cls: "st-fixed" },
  skipped: { label: "Skipped", icon: "⤼", cls: "st-skipped" },
  resolved: { label: "Already resolved", icon: "≡", cls: "st-resolved" },
  pending: { label: "Pending", icon: "○", cls: "st-pending" },
  in_progress: { label: "In progress", icon: "◐", cls: "st-progress" },
};

export function relTime(iso?: string | null, now = Date.now()): string {
  if (!iso) return "—";
  const s = Math.round((now - new Date(iso).getTime()) / 1000);
  if (s < 0) return `in ${fmtDur(-s)}`;
  if (s < 10) return "just now";
  return `${fmtDur(s)} ago`;
}

export function fmtDur(s: number): string {
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

export function fmtTime(iso?: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/** Agent commit subjects look like `fix(<rule>): <sonar message>` */
export function commitForIssue(issue: Issue, commits: Commit[]): Commit | undefined {
  if (issue.commit) return commits.find(c => c.sha.startsWith(issue.commit!));
  if (!issue.rule) return undefined;
  return commits.find(c => c.subject.startsWith(`fix(${issue.rule})`) && c.subject.includes(issue.message.slice(0, 40)))
    ?? commits.find(c => c.subject.startsWith(`fix(${issue.rule})`));
}

/** Computed server-side from the whole run.log since the run started. */
export interface RunStats {
  sessions: { start: number; end: number }[];
  progress: { t: number; fixed: number; skipped: number }[];
}
