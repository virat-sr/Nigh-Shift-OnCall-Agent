import { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  SEVERITIES, STATUS_META, commitForIssue, fmtTime, relTime,
  type Commit, type Issue, type IssueStatus, type LogEntry, type Overview,
} from "./types";
import { Empty } from "./charts";

/* ---------- shared bits ---------- */

export function StatusBadge({ s }: { s: IssueStatus }) {
  const m = STATUS_META[s];
  return <span className={`badge ${m.cls}`}><span aria-hidden>{m.icon}</span> {m.label}</span>;
}

export function SevBadge({ s }: { s: string }) {
  return <span className={`sev sev-${s.toLowerCase()}`}>{s[0] + s.slice(1).toLowerCase()}</span>;
}

function Chevron({ open }: { open: boolean }) {
  return <span className={`chev ${open ? "open" : ""}`} aria-hidden>▸</span>;
}

export function DiffView({ sha }: { sha: string }) {
  const [diff, setDiff] = useState<string | null>(null);
  const [diffError, setDiffError] = useState<string | null>(null);
  useEffect(() => {
    fetch(`/api/diff?sha=${sha}`)
      .then(r => r.json())
      .then(d => setDiff(d.diff ?? ""))
      .catch((e) => setDiffError(e.message));
  }, [sha]);
  if (diffError) return <div className="muted pad">Couldn't load diff: {diffError}</div>;
  if (diff === null) return <div className="muted pad">Loading diff…</div>;
  if (!diff) return <div className="muted pad">No diff available (commit may have been removed).</div>;
  return (
    <pre className="diff">
      {diff.split("\n").map((l, i) => {
        const cls = l.startsWith("+++") || l.startsWith("---") ? "d-file"
          : l.startsWith("+") ? "d-add" : l.startsWith("-") ? "d-del" : l.startsWith("@@") ? "d-hunk"
          : l.startsWith("diff ") ? "d-head" : "";
        return <div key={i} className={cls}>{l || " "}</div>;
      })}
    </pre>
  );
}

/* ---------- Issues ---------- */

export interface IssueFilter { status: IssueStatus | "all"; severity: string; rule: string; q: string }

export function IssuesPanel({ ov, filter, setFilter }: {
  ov: Overview; filter: IssueFilter; setFilter: (f: IssueFilter) => void;
}) {
  const issues = ov.state?.issues ?? [];
  const [open, setOpen] = useState<string | null>(null);
  const [limit, setLimit] = useState(50);

  const rows = useMemo(() => {
    const q = filter.q.toLowerCase();
    const order = (s: IssueStatus) => ({ in_progress: 0, fixed: 1, skipped: 2, resolved: 3, pending: 4 })[s];
    return issues
      .filter(i => filter.status === "all" || i.status === filter.status)
      .filter(i => filter.severity === "all" || i.severity === filter.severity)
      .filter(i => !filter.rule || i.rule === filter.rule)
      .filter(i => !q || `${i.message} ${i.file} ${i.rule}`.toLowerCase().includes(q))
      .sort((a, b) => order(a.status) - order(b.status)
        || SEVERITIES.indexOf(a.severity as never) - SEVERITIES.indexOf(b.severity as never));
  }, [issues, filter]);

  const counts = (s: IssueStatus | "all") => s === "all" ? issues.length : issues.filter(i => i.status === s).length;

  return (
    <section className="card">
      <div className="card-head">
        <h2>Issues</h2>
        <span className="muted">{rows.length} of {issues.length} shown</span>
      </div>
      <div className="filters">
        <div className="seg" role="tablist" aria-label="Status filter">
          {(["all", "fixed", "skipped", "resolved", "pending"] as const).map(s => (
            <button key={s} className={filter.status === s ? "on" : ""} onClick={() => setFilter({ ...filter, status: s })}>
              {s === "all" ? "All" : STATUS_META[s].label} <span className="count">{counts(s)}</span>
            </button>
          ))}
        </div>
        <select value={filter.severity} onChange={e => setFilter({ ...filter, severity: e.target.value })} aria-label="Severity">
          <option value="all">All severities</option>
          {SEVERITIES.map(s => <option key={s} value={s}>{s[0] + s.slice(1).toLowerCase()}</option>)}
        </select>
        <input type="search" placeholder="Search message, file, rule…" value={filter.q}
          onChange={e => setFilter({ ...filter, q: e.target.value })} />
        {filter.rule && (
          <button className="chip" onClick={() => setFilter({ ...filter, rule: "" })} title="Clear rule filter">
            rule: <code>{filter.rule}</code> ✕
          </button>
        )}
      </div>

      {rows.length === 0 ? <Empty text="No issues match these filters." /> : (
        <div className="list">
          {rows.slice(0, limit).map(i => (
            <IssueRow key={i.id} i={i} ov={ov} open={open === i.id} toggle={() => setOpen(open === i.id ? null : i.id)} />
          ))}
          {rows.length > limit && (
            <button className="more" onClick={() => setLimit(limit + 100)}>Show {Math.min(100, rows.length - limit)} more</button>
          )}
        </div>
      )}
    </section>
  );
}

function IssueRow({ i, ov, open, toggle }: { i: Issue; ov: Overview; open: boolean; toggle: () => void }) {
  const commit = i.status === "fixed" || i.status === "resolved" ? commitForIssue(i, ov.commits) : undefined;
  const [showDiff, setShowDiff] = useState(false);
  const sonarKey = i.id.replace(/^sonar-/, "");
  const sonarUrl = `${ov.config.sonarBaseUrl}/project/issues?id=${ov.config.sonarProject}&open=${sonarKey}`;
  const ghUrl = i.file ? `https://github.com/${ov.config.githubRepo}/blob/main/${i.file}${i.line ? `#L${i.line}` : ""}` : null;

  return (
    <div className={`row ${open ? "expanded" : ""}`}>
      <button className="row-main" onClick={toggle} aria-expanded={open}>
        <Chevron open={open} />
        <StatusBadge s={i.status} />
        <SevBadge s={i.severity} />
        <span className="row-msg">{i.message}</span>
        <span className="row-file mono">{i.file?.split("/").slice(-1)[0]}{i.line ? `:${i.line}` : ""}</span>
      </button>
      {open && (
        <div className="detail">
          <dl>
            <dt>Rule</dt><dd className="mono">{i.rule ?? "—"}</dd>
            <dt>Source</dt><dd>{i.source === "sonarqube" ? "SonarQube backlog" : i.source === "ci_failure" ? "CI failure" : "GitHub issue"}</dd>
            <dt>File</dt><dd className="mono wrap">{i.file ?? "—"}{i.line ? `:${i.line}` : ""}</dd>
            {i.fixedAt && (<><dt>Fixed</dt><dd>{fmtTime(i.fixedAt)} <span className="muted">({relTime(i.fixedAt)})</span></dd></>)}
            {i.skipReason && (<><dt>Skip reason</dt><dd className="wrap">{i.skipReason}</dd></>)}
            {i.prNumber && (<><dt>Pull request</dt><dd><a href={`https://github.com/${ov.config.githubRepo}/pull/${i.prNumber}`} target="_blank" rel="noreferrer">#{i.prNumber} ↗</a></dd></>)}
            {commit && (<><dt>{i.status === "resolved" ? "Resolved by" : "Commit"}</dt><dd><span className="mono">{commit.short}</span> · {commit.subject} <span className="muted">(+{commit.insertions} −{commit.deletions})</span></dd></>)}
          </dl>
          <div className="actions">
            {i.source === "sonarqube" && <a className="btn" href={sonarUrl} target="_blank" rel="noreferrer">Open in SonarQube ↗</a>}
            {ghUrl && <a className="btn" href={ghUrl} target="_blank" rel="noreferrer">View file on GitHub ↗</a>}
            {commit && <button className="btn" onClick={() => setShowDiff(!showDiff)}>{showDiff ? "Hide" : "Show"} the fix diff</button>}
          </div>
          {commit && showDiff && <DiffView sha={commit.sha} />}
        </div>
      )}
    </div>
  );
}

/* ---------- Commits ---------- */

export function CommitsPanel({ ov }: { ov: Overview }) {
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const issues = ov.state?.issues ?? [];
  const issueFor = (subject: string) => {
    const rule = /^fix\(([^)]+)\)/.exec(subject)?.[1];
    return issues.find(i => i.rule === rule && i.status === "fixed");
  };
  const needle = q.trim().toLowerCase();
  const shown = !needle ? ov.commits : ov.commits.filter(c => {
    const iss = issueFor(c.subject);
    return [c.sha, c.subject, c.author, iss?.file, iss?.message, iss?.severity]
      .some(v => v?.toLowerCase().includes(needle));
  });
  return (
    <section className="card">
      <div className="card-head">
        <h2>Fix commits</h2>
        <span className="muted">Commits in the target repo that aren't on <span className="mono">origin/main</span> yet</span>
      </div>
      {ov.commits.length > 0 && (
        <div className="note">
          <span aria-hidden>ⓘ</span> {ov.state?.prUrl
            ? <>{ov.commits.length === 1 ? "This commit is" : `These ${ov.commits.length} commits are`} on <span className="mono">{ov.state.branch}</span>, in <a href={ov.state.prUrl} target="_blank" rel="noreferrer">draft PR #{ov.state.prUrl.split("/").pop()}</a>. New fixes are pushed as they're made; nothing goes to main.</>
            : <>{ov.commits.length === 1 ? "This commit is" : `These ${ov.commits.length} commits are`} local only. They're pushed to a branch on the next cycle.</>}
        </div>
      )}
      {ov.commits.length > 0 && (
        <div className="filters">
          <input type="search" className="search-wide" autoFocus placeholder="Search commits: rule (e.g. kubernetes, S2871), file, message or SHA…"
            value={q} onChange={e => setQ(e.target.value)} aria-label="Search commits" />
          <span className="muted">{needle ? `${shown.length} of ${ov.commits.length} commits` : `${ov.commits.length} commits`}</span>
          {needle && <button className="chip" onClick={() => setQ("")}>Clear ✕</button>}
        </div>
      )}
      {ov.commits.length === 0 ? <Empty text="No unpushed fix commits." />
        : shown.length === 0 ? <Empty text={`No commits match "${q}".`} /> : (
        <div className="list">
          {shown.map(c => {
            const issue = issueFor(c.subject);
            const isOpen = open === c.sha;
            return (
              <div key={c.sha} className={`row ${isOpen ? "expanded" : ""}`}>
                <button className="row-main" onClick={() => setOpen(isOpen ? null : c.sha)} aria-expanded={isOpen}>
                  <Chevron open={isOpen} />
                  <span className="mono sha">{c.short}</span>
                  <span className="row-msg"><Highlight text={c.subject} q={needle} /></span>
                  <span className="stat"><span className="add">+{c.insertions}</span> <span className="del">−{c.deletions}</span></span>
                  <span className="muted row-time">{relTime(c.date)}</span>
                </button>
                {isOpen && (
                  <div className="detail">
                    <dl>
                      <dt>Author</dt><dd>{c.author}</dd>
                      <dt>Date</dt><dd>{fmtTime(c.date)}</dd>
                      <dt>Changes</dt><dd>{c.files} file{c.files !== 1 ? "s" : ""}, +{c.insertions} −{c.deletions}</dd>
                      {issue && (<><dt>Fixes</dt><dd><SevBadge s={issue.severity} /> {issue.message} <span className="mono muted">{issue.file}:{issue.line}</span></dd></>)}
                    </dl>
                    <DiffView sha={c.sha} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/* ---------- Activity log ---------- */

const LEVELS = ["FIX", "SKIP", "WARN", "ERROR", "INFO"] as const;
type Level = typeof LEVELS[number];
const LEVEL_INFO: Record<Level, { label: string; hint: string }> = {
  FIX:   { label: "Fixed",    hint: "An issue was fixed and committed" },
  SKIP:  { label: "Skipped",  hint: "An issue was tried but not committed" },
  WARN:  { label: "Warnings", hint: "Retries, timeouts, model fallbacks" },
  ERROR: { label: "Errors",   hint: "Something failed" },
  INFO:  { label: "Info",     hint: "Routine progress: cycles, Tirion tool calls, steps" },
};
const PRESETS: { name: string; levels: Level[] }[] = [
  { name: "Everything", levels: [...LEVELS] },
  { name: "Results only", levels: ["FIX", "SKIP"] },
  { name: "Problems only", levels: ["WARN", "ERROR"] },
];

/** Wraps matches of q in <mark>. */
function Highlight({ text, q }: { text: string; q: string }) {
  if (!q) return <>{text}</>;
  const parts: React.ReactNode[] = [];
  const lower = text.toLowerCase();
  let i = 0;
  for (let at = lower.indexOf(q); at !== -1; at = lower.indexOf(q, i)) {
    parts.push(text.slice(i, at), <mark key={at}>{text.slice(at, at + q.length)}</mark>);
    i = at + q.length;
  }
  parts.push(text.slice(i));
  return <>{parts}</>;
}

export function ActivityPanel({ log }: { log: LogEntry[] }) {
  const [levels, setLevels] = useState<Set<string>>(new Set(LEVELS));
  const [q, setQ] = useState("");
  const [follow, setFollow] = useState(true);
  const [open, setOpen] = useState<number | null>(null);
  const end = useRef<HTMLDivElement>(null);

  const rows = log.filter(e => levels.has(e.level) || (!LEVELS.includes(e.level as never) && levels.has("INFO")))
    .filter(e => !q || e.msg.toLowerCase().includes(q.toLowerCase()));

  useEffect(() => { if (follow) end.current?.scrollIntoView({ block: "nearest" }); }, [rows.length, follow]);

  const toggle = (l: string) => {
    const n = new Set(levels);
    n.has(l) ? n.delete(l) : n.add(l);
    setLevels(n);
  };
  const countOf = (l: Level) => log.filter(e => l === "INFO" ? !LEVELS.slice(0, 4).includes(e.level as never) : e.level === l).length;
  const activePreset = PRESETS.find(p => p.levels.length === levels.size && p.levels.every(l => levels.has(l)))?.name;

  return (
    <section className="card">
      <div className="card-head">
        <h2>Activity log</h2>
        <span className="muted">{rows.length} entries · <span className="mono">run.log</span></span>
      </div>
      <div className="filters">
        <span className="filter-label">Quick view</span>
        <div className="seg" role="radiogroup" aria-label="Quick view">
          {PRESETS.map(p => (
            <button key={p.name} role="radio" aria-checked={activePreset === p.name}
              className={activePreset === p.name ? "on" : ""} onClick={() => setLevels(new Set(p.levels))}>{p.name}</button>
          ))}
        </div>
        <input type="search" placeholder="Search log…" value={q} onChange={e => setQ(e.target.value)} aria-label="Search log" />
        <label className="check"><input type="checkbox" checked={follow} onChange={e => setFollow(e.target.checked)} /> Auto-scroll to newest</label>
      </div>
      <div className="filters">
        <span className="filter-label">Show</span>
        {LEVELS.map(l => {
          const on = levels.has(l);
          return (
            <button key={l} className={`level-chip lc-${l.toLowerCase()} ${on ? "on" : "off"}`} aria-pressed={on}
              title={`${LEVEL_INFO[l].hint}. Click to ${on ? "hide" : "show"}.`} onClick={() => toggle(l)}>
              <span className="tick" aria-hidden>{on ? "✓" : ""}</span>
              {LEVEL_INFO[l].label} <span className="count">{countOf(l)}</span>
            </button>
          );
        })}
        <button className="link-btn" onClick={() => setLevels(new Set(LEVELS))} disabled={levels.size === LEVELS.length}>Show all</button>
        <span className="muted">Showing {rows.length} of {log.length}</span>
      </div>
      <div className="log">
        {rows.length === 0 && <Empty text={levels.size === 0 ? "All categories are hidden. Click a category above, or Show all." : "No log entries match."} />}
        {rows.map(e => {
          const long = e.msg.length > 160;
          return (
            <div key={e.i} className={`log-row ${long ? "clickable" : ""}`}
              {...(long ? {
                role: "button", tabIndex: 0, "aria-expanded": open === e.i,
                onClick: () => setOpen(open === e.i ? null : e.i),
                onKeyDown: (ev: React.KeyboardEvent) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); setOpen(open === e.i ? null : e.i); } },
              } : {})}>
              <span className="log-ts mono">{e.ts ? new Date(e.ts).toLocaleTimeString() : ""}</span>
              <span className={`lvl lvl-${e.level.toLowerCase()}`}>{e.level}</span>
              <span className={`log-msg ${open === e.i ? "full" : ""}`}>{e.msg}</span>
              {long && <Chevron open={open === e.i} />}
            </div>
          );
        })}
        <div ref={end} />
      </div>
    </section>
  );
}

/* ---------- Morning report ---------- */

export function ReportPanel() {
  const [md, setMd] = useState<string | null | undefined>(undefined);
  const [mdError, setMdError] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/report")
      .then(r => r.json())
      .then(d => setMd(d.markdown))
      .catch((e) => setMdError(e.message));
  }, []);
  return (
    <section className="card">
      <div className="card-head">
        <h2>Morning report</h2>
        <span className="muted"><span className="mono">morning-report.md</span> · written by the reporter agent when a run ends</span>
      </div>
      {md === undefined ? <div className="muted pad">Loading…</div>
        : mdError ? <div className="muted pad">Error: {mdError}</div>
        : md === null ? <Empty text="No report yet. It's generated when the agent stops." />
        : <article className="md"><ReactMarkdown remarkPlugins={[remarkGfm]}>{md}</ReactMarkdown></article>}
    </section>
  );
}
