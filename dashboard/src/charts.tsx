import {
  Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis, Area, AreaChart, Cell,
} from "recharts";
import { PALETTE, type Mode } from "./theme";
import { SEVERITIES, type Issue, type Metrics, fmtTime } from "./types";

type P = (typeof PALETTE)[Mode];

function ChartTooltip({ active, payload, label, p, unit = "" }: {
  active?: boolean; payload?: Array<{ name: string; value: number; color: string; dataKey: string }>;
  label?: string; p: P; unit?: string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="tip" style={{ background: p.surface, color: p.text, borderColor: p.grid }}>
      <div className="tip-title">{label}</div>
      {payload.map(r => (
        <div key={r.dataKey} className="tip-row">
          <span className="swatch" style={{ background: r.color }} />
          <span className="tip-name">{r.name}</span>
          <span className="tip-val">{r.value}{unit}</span>
        </div>
      ))}
    </div>
  );
}

/** Horizontal stacked bars: backlog per severity split by outcome. */
export function SeverityChart({ issues, mode, onPick }: { issues: Issue[]; mode: Mode; onPick: (sev: string) => void }) {
  const p = PALETTE[mode];
  const data = SEVERITIES.map(sev => {
    const of = issues.filter(i => i.severity === sev);
    return {
      sev: sev[0] + sev.slice(1).toLowerCase(),
      raw: sev,
      fixed: of.filter(i => i.status === "fixed").length,
      skipped: of.filter(i => i.status === "skipped").length,
      pending: of.filter(i => i.status === "pending" || i.status === "in_progress").length,
    };
  }).filter(d => d.fixed + d.skipped + d.pending > 0);

  return (
    <ResponsiveContainer width="100%" height={Math.max(180, data.length * 46 + 40)}>
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 16, bottom: 4, left: 8 }} barCategoryGap={10}>
        <CartesianGrid horizontal={false} stroke={p.grid} />
        <XAxis type="number" allowDecimals={false} tick={{ fill: p.text2, fontSize: 12 }} axisLine={false} tickLine={false} />
        <YAxis type="category" dataKey="sev" width={70} tick={{ fill: p.text2, fontSize: 12 }} axisLine={false} tickLine={false} />
        <Tooltip cursor={{ fill: p.grid, opacity: 0.4 }} content={<ChartTooltip p={p} />} />
        {(["fixed", "skipped", "pending"] as const).map((k, idx, arr) => (
          <Bar isAnimationActive={false} key={k} dataKey={k} name={k[0].toUpperCase() + k.slice(1)} stackId="s" fill={p[k]}
            stroke={p.surface} strokeWidth={2} radius={idx === arr.length - 1 ? [0, 4, 4, 0] : 0}
            cursor="pointer" onClick={(d) => { const raw = (d.payload as { raw?: string } | undefined)?.raw; if (raw) onPick(raw); }} maxBarSize={28} />
        ))}
      </BarChart>
    </ResponsiveContainer>
  );
}

/** Cumulative fixes & skips over the run, derived from the activity log. */
/** Running totals over the whole run, from the run's start to now (computed server-side from all of run.log). */
export function ProgressChart({ progress, startedAt, mode }: { progress: { t: number; fixed: number; skipped: number }[]; startedAt?: string; mode: Mode }) {
  const p = PALETTE[mode];
  if (progress.length === 0) return <Empty text="No fixes or skips logged yet. The chart fills in as the agent works." />;
  const start = startedAt ? Date.parse(startedAt) : progress[0].t - 60_000;
  const last = progress[progress.length - 1];
  const data = [{ t: start, fixed: 0, skipped: 0 }, ...progress, { t: Math.max(Date.now(), last.t), fixed: last.fixed, skipped: last.skipped }];

  return (
    <ResponsiveContainer width="100%" height={220}>
      <AreaChart data={data} margin={{ top: 8, right: 16, bottom: 4, left: -16 }}>
        <CartesianGrid vertical={false} stroke={p.grid} />
        <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]}
          tickFormatter={t => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
          tick={{ fill: p.text2, fontSize: 12 }} axisLine={false} tickLine={false} minTickGap={40} />
        <YAxis allowDecimals={false} tick={{ fill: p.text2, fontSize: 12 }} axisLine={false} tickLine={false} />
        <Tooltip content={({ active, payload, label }) =>
          <ChartTooltip active={active} payload={payload as never} label={Number.isFinite(Number(label)) && label !== undefined ? fmtTime(new Date(Number(label)).toISOString()) : ""} p={p} />}
          cursor={{ stroke: p.text2, strokeDasharray: "3 3" }} />
        <Area isAnimationActive={false} type="stepAfter" dataKey="fixed" name="Fixed (total)" stroke={p.fixed} fill={p.fixed} fillOpacity={0.15} strokeWidth={2} dot={{ r: 4, fill: p.fixed, stroke: p.surface, strokeWidth: 2 }} />
        <Area isAnimationActive={false} type="stepAfter" dataKey="skipped" name="Skipped (total)" stroke={p.skipped} fill={p.skipped} fillOpacity={0.12} strokeWidth={2} dot={{ r: 4, fill: p.skipped, stroke: p.surface, strokeWidth: 2 }} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

/** Top N SonarQube rules by open-issue count. */
export function RulesChart({ issues, mode, onPick }: { issues: Issue[]; mode: Mode; onPick: (rule: string) => void }) {
  const p = PALETTE[mode];
  const counts = new Map<string, number>();
  for (const i of issues) if (i.rule && i.status !== "fixed" && i.status !== "resolved") counts.set(i.rule, (counts.get(i.rule) ?? 0) + 1);
  const data = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([rule, n]) => ({ rule, n }));
  if (!data.length) return <Empty text="No open issues." />;
  return (
    <ResponsiveContainer width="100%" height={data.length * 30 + 30}>
      <BarChart data={data} layout="vertical" margin={{ top: 0, right: 36, bottom: 0, left: 8 }} barCategoryGap={6}>
        <XAxis type="number" hide />
        <YAxis type="category" dataKey="rule" width={170} tick={{ fill: p.text2, fontSize: 12, fontFamily: "ui-monospace, monospace" }} axisLine={false} tickLine={false} />
        <Tooltip cursor={{ fill: p.grid, opacity: 0.4 }} content={<ChartTooltip p={p} unit=" open" />} />
        <Bar isAnimationActive={false} dataKey="n" name="Open issues" fill={p.series1} radius={[0, 4, 4, 0]} maxBarSize={18} cursor="pointer"
          label={{ position: "right", fill: p.text2, fontSize: 12 }} onClick={(d) => { const rule = (d.payload as { rule?: string } | undefined)?.rule; if (rule) onPick(rule); }}>
          {data.map(d => <Cell key={d.rule} />)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

const METRICS: Array<{ key: string; label: string; kind: "count" | "rating" | "pct"; lowerIsBetter: boolean }> = [
  { key: "bugs", label: "Bugs", kind: "count", lowerIsBetter: true },
  { key: "vulnerabilities", label: "Vulnerabilities", kind: "count", lowerIsBetter: true },
  { key: "code_smells", label: "Code smells", kind: "count", lowerIsBetter: true },
  { key: "reliability_rating", label: "Reliability", kind: "rating", lowerIsBetter: true },
  { key: "security_rating", label: "Security", kind: "rating", lowerIsBetter: true },
  { key: "sqale_rating", label: "Maintainability", kind: "rating", lowerIsBetter: true },
  { key: "duplicated_lines_density", label: "Duplication", kind: "pct", lowerIsBetter: true },
  { key: "coverage", label: "Coverage", kind: "pct", lowerIsBetter: false },
];

const fmtMetric = (v: unknown, kind: string) => {
  if (v === undefined || v === null || v === "") return "—";
  const n = Number(v);
  if (kind === "rating") return "ABCDE"[Math.round(n) - 1] ?? String(v);
  if (kind === "pct") return `${n.toFixed(1)}%`;
  return n.toLocaleString();
};

/** Baseline (run start) vs live SonarQube values. */
export function MetricsTable({ before, now }: { before: Metrics | null; now: Metrics | null }) {
  if (!before && !now) return <Empty text="No SonarQube metrics yet." />;
  return (
    <table className="metrics">
      <thead><tr><th>Metric</th><th>Run start</th><th>Now</th><th>Change</th></tr></thead>
      <tbody>
        {METRICS.filter(m => (before && m.key in before) || (now && m.key in now)).map(m => {
          const b = before?.[m.key], n = now?.[m.key];
          const d = b !== undefined && n !== undefined ? Number(n) - Number(b) : null;
          const better = d !== null && d !== 0 && (d < 0) === m.lowerIsBetter;
          return (
            <tr key={m.key}>
              <td>{m.label}</td>
              <td className="num">{m.kind === "rating" ? <Rating v={b} /> : fmtMetric(b, m.kind)}</td>
              <td className="num">{m.kind === "rating" ? <Rating v={n} /> : fmtMetric(n, m.kind)}</td>
              <td className={`num delta ${d === null || d === 0 ? "" : better ? "good" : "bad"}`}>
                {d === null ? "—" : d === 0 ? "no change" : `${better ? "▼ better" : "▲ worse"} ${Math.abs(d).toFixed(m.kind === "pct" ? 1 : 0)}`}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Rating({ v }: { v: unknown }) {
  if (v === undefined || v === null) return <>—</>;
  const l = "ABCDE"[Math.round(Number(v)) - 1] ?? "?";
  return <span className={`rating r-${l}`} title={`Rating ${l}`}>{l}</span>;
}

export function Empty({ text }: { text: string }) {
  return <div className="empty">{text}</div>;
}
