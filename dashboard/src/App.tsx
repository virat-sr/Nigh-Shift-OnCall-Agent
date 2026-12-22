import { useCallback, useEffect, useState } from "react";
import { MetricsTable, ProgressChart, RulesChart, SeverityChart, Empty } from "./charts";
import { ActivityPanel, CommitsPanel, IssuesPanel, ReportPanel, SevBadge, StatusBadge, type IssueFilter } from "./panels";
import { useMode } from "./theme";
import { fmtDur, fmtTime, relTime, type LogEntry, type Overview } from "./types";

type Tab = "overview" | "issues" | "commits" | "activity" | "report";
const TABS: Array<{ id: Tab; label: string }> = [
  { id: "overview", label: "Overview" },
  { id: "issues", label: "Issues" },
  { id: "commits", label: "Commits" },
  { id: "activity", label: "Activity" },
  { id: "report", label: "Morning report" },
];

export default function App() {
  const [mode, setMode, pref] = useMode();
  const [ov, setOv] = useState<Overview | null>(null);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>(() => (location.hash.slice(1) as Tab) || "overview");
  const [live, setLive] = useState(true);
  const [now, setNow] = useState(Date.now());
  const [filter, setFilter] = useState<IssueFilter>({ status: "all", severity: "all", rule: "", q: "" });

  const load = useCallback(async () => {
    try {
      const [o, l] = await Promise.all([fetch("/api/overview").then(r => r.json()), fetch("/api/log").then(r => r.json())]);
      setOv(o); setLog(l); setErr(null);
    } catch (e) { setErr(String(e)); }
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!live) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [live, load]);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  useEffect(() => { location.hash = tab; }, [tab]);

  const goIssues = (f: Partial<IssueFilter>) => { setFilter({ status: "all", severity: "all", rule: "", q: "", ...f }); setTab("issues"); };

  if (!ov) return <div className="boot">{err ? `Can't reach the dashboard API: ${err}` : "Loading NightShift…"}</div>;

  const s = ov.state;
  const issues = s?.issues ?? [];
  const n = {
    fixed: issues.filter(i => i.status === "fixed").length,
    skipped: issues.filter(i => i.status === "skipped").length,
    pending: issues.filter(i => i.status === "pending" || i.status === "in_progress").length,
    ci: issues.filter(i => i.source === "ci_failure").length,
    ciFixed: issues.filter(i => i.source === "ci_failure" && i.status === "fixed").length,
  };
  const attempted = n.fixed + n.skipped;
  const successRate = attempted ? Math.round((n.fixed / attempted) * 100) : null;

  // Next cycle countdown from the last "Sleeping Ns" log line
  const sleep = [...log].reverse().find(e => /^Sleeping (\d+)s/.test(e.msg));
  const nextAt = sleep?.ts ? new Date(sleep.ts).getTime() + Number(/^Sleeping (\d+)s/.exec(sleep.msg)![1]) * 1000 : null;
  const lastCycle = [...log].reverse().find(e => /^--- Cycle \d+/.test(e.msg));
  const cycleNo = lastCycle ? /Cycle (\d+)/.exec(lastCycle.msg)![1] : null;
  const stoppedLine = [...log].reverse().find(e => /Received SIG|Fatal/.test(e.msg));

  // Active runtime: sum of agent sessions in run.log (start = the "Agent Starting" banner,
  // end = last log line before the next start, or now if this session is still running)
  const timed = log.filter(e => e.ts);
  let runtimeMs = 0, sessions = 0, sessStart: number | null = null, lastTs: number | null = null;
  for (const e of timed) {
    const t = new Date(e.ts!).getTime();
    if (/Agent Starting/.test(e.msg)) {
      if (sessStart !== null && lastTs !== null) runtimeMs += lastTs - sessStart;
      sessStart = t; sessions++;
    }
    lastTs = t;
  }
  if (sessStart !== null && lastTs !== null) runtimeMs += (ov.process.running ? now : lastTs) - sessStart;
  const runtimeMin = Math.floor(runtimeMs / 60000);
  const runtimeLabel = runtimeMin >= 60 ? `${Math.floor(runtimeMin / 60)}h ${runtimeMin % 60}m` : `${runtimeMin}m`;

  // Current attempt: the last "Fixing:" line with no outcome logged after it
  const lastFixing = [...log].reverse().find(e => /^Fixing: /.test(e.msg));
  const outcomeAfter = lastFixing && log.some(e => e.i > lastFixing.i && /^(Fixed|Skipped|Fix error)/.test(e.msg));
  const current = ov.process.running && lastFixing && !outcomeAfter ? lastFixing : null;
  const currentSteps = current ? log.filter(e => e.i > current.i && /Tirion stderr: tool:|Tirion: invoking|retry|trying /.test(e.msg)) : [];

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <span className="logo" aria-hidden>🌙</span>
          <div>
            <h1>NightShift On-Call</h1>
            <div className="sub">
              <a href={`https://github.com/${ov.config.githubRepo}`} target="_blank" rel="noreferrer" className="mono">{ov.config.githubRepo}</a>
              {s && <> · run <span className="mono">{s.runId.replace("nightshift-", "#")}</span></>}
            </div>
          </div>
        </div>
        <div className="top-right">
          <div className={`pill ${ov.process.running ? "pill-on" : "pill-off"}`} title={ov.process.pid ? `PID ${ov.process.pid}` : "Agent process not found"}>
            <span className="dot" aria-hidden />
            {ov.process.running ? <>Running{cycleNo && ` · cycle ${cycleNo}`}</> : "Stopped"}
          </div>
          {ov.process.running && nextAt && (
            <span className="muted small">{nextAt > now ? `next cycle in ${fmtDur(Math.round((nextAt - now) / 1000))}` : "cycle in progress…"}</span>
          )}
          <button className={`btn ${live ? "btn-on" : ""}`} onClick={() => setLive(!live)} title="Auto-refresh every 5s">
            {live ? "● Live" : "❚❚ Paused"}
          </button>
          <button className="btn" onClick={load} title="Refresh now">↻</button>
          <select value={pref} onChange={e => setMode(e.target.value as never)} aria-label="Theme" className="theme">
            <option value="system">◐ System</option><option value="light">☀ Light</option><option value="dark">☾ Dark</option>
          </select>
        </div>
      </header>

      <nav className="tabs" role="tablist">
        {TABS.map(t => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "on" : ""} onClick={() => setTab(t.id)}>
            {t.label}
            {t.id === "issues" && <span className="count">{issues.length}</span>}
            {t.id === "commits" && ov.commits.length > 0 && <span className="count">{ov.commits.length}</span>}
            {t.id === "activity" && log.some(e => e.level === "ERROR") && <span className="count count-bad">{log.filter(e => e.level === "ERROR").length} err</span>}
          </button>
        ))}
      </nav>

      {err && <div className="banner bad">⚠ Lost connection to the dashboard API. Retrying… ({err})</div>}
      {!s && <div className="banner">No <span className="mono">state.json</span> yet. Start the agent with <span className="mono">npm start</span> and this page fills in.</div>}

      <main>
        {tab === "overview" && (
          <>
            {current && (
              <section className="card working">
                <div className="card-head">
                  <h2><span className="spinner" aria-hidden /> Working on now</h2>
                  <span className="muted">started {relTime(current.ts, now)} · {currentSteps.length} step{currentSteps.length === 1 ? "" : "s"} so far</span>
                </div>
                <div className="working-msg">{current.msg.replace(/^Fixing: /, "")}</div>
                {currentSteps.length > 0 && (
                  <div className="muted small mono working-last">
                    latest: {currentSteps[currentSteps.length - 1].msg.replace(/^Tirion stderr: /, "").slice(0, 160)}
                  </div>
                )}
              </section>
            )}
            {!current && ov.process.running && nextAt && nextAt > now && (
              <div className="banner">Waiting for the next cycle in {fmtDur(Math.round((nextAt - now) / 1000))}. Each cycle checks CI, then works on one issue (a rule not tried yet first, then highest severity).</div>
            )}
            <section className="kpis">
              <Kpi label="Fixed" value={n.fixed} tone="good" icon="✓" hint="Issues Tirion fixed and committed" onClick={() => goIssues({ status: "fixed" })} />
              <Kpi label="Skipped" value={n.skipped} tone="warn" icon="⤼" hint="Attempted but not fixable safely" onClick={() => goIssues({ status: "skipped" })} />
              <Kpi label="Pending" value={n.pending} icon="○" hint="Still in the backlog" onClick={() => goIssues({ status: "pending" })} />
              <Kpi label="Success rate" value={successRate === null ? "—" : `${successRate}%`} icon="◎" hint={`${n.fixed} of ${attempted} attempted`} />
              <Kpi label="Runtime" value={runtimeLabel} icon="⏱" hint={`${runtimeMin} min active · ${sessions} session${sessions === 1 ? "" : "s"}`} />
              <Kpi label="CI failures" value={`${n.ciFixed}/${n.ci}`} icon="⚙" hint="Fixed / detected this run" />
              <div className="kpi">
                <div className="kpi-label"><span aria-hidden>⇪</span> Unpushed</div>
                <div className="kpi-value">{ov.commits.length}</div>
                <div className="kpi-hint">local fix commits to review</div>
              </div>
            </section>

            <div className="grid">
              <section className="card">
                <div className="card-head"><h2>Backlog by severity</h2><span className="muted">click a bar to filter</span></div>
                <Legend />
                {issues.length ? <SeverityChart issues={issues} mode={mode} onPick={sev => goIssues({ severity: sev })} /> : <Empty text="No issues loaded." />}
              </section>
              <section className="card">
                <div className="card-head"><h2>Progress this run</h2><span className="muted">running total</span></div>
                <div className="legend">
                  <span><i className="swatch sw-fixed" /> Fixed</span><span><i className="swatch sw-skipped" /> Skipped</span>
                </div>
                <ProgressChart log={log} mode={mode} />
              </section>
              <section className="card">
                <div className="card-head"><h2>Top open rules</h2><span className="muted">click to see issues</span></div>
                <RulesChart issues={issues} mode={mode} onPick={rule => goIssues({ rule })} />
              </section>
              <section className="card">
                <div className="card-head"><h2>Code health</h2><span className="muted">SonarQube, refreshed every minute</span></div>
                <MetricsTable before={s?.metrics.before ?? null} now={ov.sonarNow} />
              </section>
            </div>

            <div className="grid">
              <section className="card">
                <div className="card-head"><h2>Recent outcomes</h2><button className="link" onClick={() => setTab("activity")}>Full log →</button></div>
                <RecentOutcomes ov={ov} />
              </section>
              <section className="card">
                <div className="card-head"><h2>Run details</h2></div>
                <dl className="facts">
                  <dt>Status</dt><dd>{ov.process.running ? `Running (PID ${ov.process.pid})` : stoppedLine ? `Stopped ${relTime(stoppedLine.ts, now)}` : "Not running"}</dd>
                  <dt>Active runtime</dt><dd>{runtimeMin} min <span className="muted">({sessions} session{sessions === 1 ? "" : "s"}, excludes time stopped)</span></dd>
                  <dt>Started</dt><dd>{fmtTime(s?.startedAt)} <span className="muted">({relTime(s?.startedAt, now)})</span></dd>
                  <dt>Last checkpoint</dt><dd>{fmtTime(s?.lastCheckpoint)} <span className="muted">({relTime(s?.lastCheckpoint, now)})</span></dd>
                  <dt>Last CI check</dt><dd>{fmtTime(s?.ciCheckedAt)}</dd>
                  <dt>Agent model</dt><dd className="mono">{ov.config.model}</dd>
                  <dt>Tirion model</dt><dd className="mono">{ov.config.tirionModel ?? "—"}</dd>
                  <dt>Cycle interval</dt><dd>{fmtDur(ov.config.cycleIntervalMs / 1000)}</dd>
                  <dt>Protected paths</dt><dd className="mono">{ov.config.excludePaths}</dd>
                  <dt>SonarQube</dt><dd><a href={`${ov.config.sonarBaseUrl}/project/overview?id=${ov.config.sonarProject}`} target="_blank" rel="noreferrer" className="mono">{ov.config.sonarProject} ↗</a></dd>
                </dl>
              </section>
            </div>
          </>
        )}
        {tab === "issues" && <IssuesPanel ov={ov} filter={filter} setFilter={setFilter} />}
        {tab === "commits" && <CommitsPanel ov={ov} />}
        {tab === "activity" && <ActivityPanel log={log} />}
        {tab === "report" && <ReportPanel />}
      </main>
      <footer className="muted small">Updated {relTime(ov.serverTime, now)} · reads <span className="mono">state.json</span>, <span className="mono">run.log</span> and the target repo locally</footer>
    </div>
  );
}

function Kpi({ label, value, tone, icon, hint, onClick }: {
  label: string; value: number | string; tone?: "good" | "warn"; icon: string; hint: string; onClick?: () => void;
}) {
  return (
    <div className={`kpi ${tone ? `kpi-${tone}` : ""} ${onClick ? "clickable" : ""}`} onClick={onClick}
      role={onClick ? "button" : undefined} tabIndex={onClick ? 0 : undefined}
      onKeyDown={e => { if (onClick && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onClick(); } }}>
      <div className="kpi-label"><span aria-hidden>{icon}</span> {label}</div>
      <div className="kpi-value">{value}</div>
      <div className="kpi-hint">{hint}{onClick && " →"}</div>
    </div>
  );
}

function Legend() {
  return (
    <div className="legend">
      <span><i className="swatch sw-fixed" /> Fixed</span>
      <span><i className="swatch sw-skipped" /> Skipped</span>
      <span><i className="swatch sw-pending" /> Pending</span>
    </div>
  );
}

function RecentOutcomes({ ov }: { ov: Overview }) {
  const done = (ov.state?.issues ?? []).filter(i => i.status === "fixed" || i.status === "skipped")
    .sort((a, b) => (b.fixedAt ?? "").localeCompare(a.fixedAt ?? "")).slice(0, 8);
  if (!done.length) return <Empty text="Nothing attempted yet." />;
  return (
    <ul className="recent">
      {done.map(i => (
        <li key={i.id}>
          <StatusBadge s={i.status} />
          <SevBadge s={i.severity} />
          <div className="recent-body">
            <div>{i.message}</div>
            <div className="muted small mono">{i.file}{i.line ? `:${i.line}` : ""}{i.fixedAt && ` · ${relTime(i.fixedAt)}`}</div>
            {i.skipReason && <div className="muted small">Skipped: {i.skipReason.slice(0, 140)}{i.skipReason.length > 140 ? "…" : ""}</div>}
          </div>
        </li>
      ))}
    </ul>
  );
}
