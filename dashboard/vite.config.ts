import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync, existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { resolve } from "node:path";

/**
 * Local read-only API for the dashboard. Everything is read from the agent's
 * working files in the project root; secrets in .env never leave this process.
 */
const ROOT = resolve(__dirname, "..");

function loadEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  try {
    for (const line of readFileSync(resolve(ROOT, ".env"), "utf-8").split("\n")) {
      const t = line.trim();
      if (!t || t.startsWith("#") || !t.includes("=")) continue;
      const i = t.indexOf("=");
      env[t.slice(0, i).trim()] = t.slice(i + 1).trim();
    }
  } catch { /* no .env */ }
  return { ...env, ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k in env)) as Record<string, string> };
}

const run = (cmd: string, args: string[], cwd?: string) =>
  new Promise<string>((res) =>
    execFile(cmd, args, { cwd, maxBuffer: 20 * 1024 * 1024, timeout: 15_000 }, (err, out) => res(err ? "" : out)));

/**
 * Run-wide stats from the WHOLE run.log (the /api/log feed is capped at the last 2000 lines,
 * which Tirion's tool-call lines fill within an hour). Only entries since the run's start count.
 * Sessions: each "Agent Starting" banner to the last line before the next one.
 */
let statsCache: { key: string; data: unknown } = { key: "", data: null };
function runStats(logFile: string, startedAt: string | undefined) {
  const text = readText(logFile) ?? "";
  const key = `${text.length}|${startedAt}`;
  if (statsCache.key === key) return statsCache.data;
  const since = startedAt ? Date.parse(startedAt) - 60_000 : 0; // the startup banner is logged just before the state is created
  const sessions: { start: number; end: number }[] = [];
  const progress: { t: number; fixed: number; skipped: number }[] = [];
  let fixed = 0, skipped = 0;
  for (const line of text.split("\n")) {
    if (line.charCodeAt(0) !== 91) continue; // "["
    const t = Date.parse(line.slice(1, 25));
    if (!Number.isFinite(t) || t < since) continue;
    const msg = line.slice(line.indexOf("] ", 27) + 2);
    if (/^=== (NightShift On-Call|Nocturne) Agent Starting/.test(msg)) sessions.push({ start: t, end: t });
    else if (sessions.length) sessions[sessions.length - 1].end = t;
    if (/^(Fixed|CI fix applied):/.test(msg)) progress.push({ t, fixed: ++fixed, skipped });
    else if (/^(Skipped|CI fix skipped):|^Fix error for /.test(msg)) progress.push({ t, fixed, skipped: ++skipped });
    else if (/^Already resolved: .*\(was skipped\)/.test(msg)) progress.push({ t, fixed, skipped: --skipped });
    // The agent's own totals come from state.json, so they include what the log events miss, such as fixes reversed in review
    const total = /^Progress: (\d+) fixed, (\d+) skipped/.exec(msg);
    if (total && (Number(total[1]) !== fixed || Number(total[2]) !== skipped)) {
      fixed = Number(total[1]); skipped = Number(total[2]);
      progress.push({ t, fixed, skipped });
    }
  }
  statsCache = { key, data: { sessions, progress } };
  return statsCache.data;
}

const readText = (file: string) => {
  const p = resolve(ROOT, file);
  return existsSync(p) ? readFileSync(p, "utf-8") : null;
};

async function agentProcess() {
  const pids = (await run("pgrep", ["-f", "tsx src/index.ts"])).split("\n").filter(Boolean);
  for (const pid of pids) {
    const cwd = (await run("lsof", ["-a", "-p", pid, "-d", "cwd", "-Fn"])).split("\n").find(l => l.startsWith("n"));
    if (cwd?.slice(1) === ROOT) return { running: true, pid: Number(pid) };
  }
  return { running: false, pid: null };
}

async function commits(repo: string) {
  if (!repo || !existsSync(repo)) return [];
  const SEP = "\u001f";
  const out = await run("git", ["log", "origin/main..HEAD", `--format=%H${SEP}%h${SEP}%an${SEP}%aI${SEP}%s`, "--shortstat"], repo);
  const list: Array<Record<string, unknown>> = [];
  for (const line of out.split("\n")) {
    if (line.includes(SEP)) {
      const [sha, short, author, date, subject] = line.split(SEP);
      list.push({ sha, short, author, date, subject, files: 0, insertions: 0, deletions: 0 });
    } else if (line.trim() && list.length) {
      const c = list[list.length - 1];
      // " 3 files changed, 10 insertions(+), 2 deletions(-)": parse each comma part with an anchored regex
      for (const part of line.split(",")) {
        const m = /^\s*(\d+) (file|insertion|deletion)/.exec(part);
        if (!m) continue;
        const n = Number(m[1]);
        if (m[2] === "file") c.files = n;
        else if (m[2] === "insertion") c.insertions = n;
        else c.deletions = n;
      }
    }
  }
  return list;
}

async function sonarNow(env: Record<string, string>) {
  if (!env.SONAR_TOKEN || !env.SONAR_PROJECT) return null;
  const base = env.SONAR_BASE_URL || "https://sonarcloud.io";
  const keys = "bugs,code_smells,vulnerabilities,coverage,sqale_rating,reliability_rating,security_rating,duplicated_lines_density";
  try {
    const r = await fetch(`${base}/api/measures/component?component=${env.SONAR_PROJECT}&metricKeys=${keys}`,
      { headers: { Authorization: `Bearer ${env.SONAR_TOKEN}` } });
    if (!r.ok) return null;
    const d = await r.json() as { component: { measures: Array<{ metric: string; value: string }> } };
    return Object.fromEntries(d.component.measures.map(m => [m.metric, Number(m.value)]));
  } catch { return null; }
}

let sonarCache: { at: number; data: unknown } = { at: 0, data: null };

function api(): Plugin {
  return {
    name: "nocturne-api",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith("/api/")) return next();
        const env = loadEnv();
        const url = new URL(req.url, "http://x");
        const send = (body: unknown, status = 200) => {
          res.statusCode = status;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify(body));
        };
        try {
          switch (url.pathname) {
            case "/api/overview": {
              const stateRaw = readText(env.STATE_FILE || "state.json");
              if (Date.now() - sonarCache.at > 60_000) sonarCache = { at: Date.now(), data: await sonarNow(env) };
              return send({
                state: stateRaw ? JSON.parse(stateRaw) : null,
                process: await agentProcess(),
                commits: await commits(env.TARGET_REPO_PATH),
                stats: runStats(env.LOG_FILE || "run.log", stateRaw ? JSON.parse(stateRaw).startedAt : undefined),
                sonarNow: sonarCache.data,
                config: {
                  githubRepo: env.GITHUB_REPO,
                  sonarProject: env.SONAR_PROJECT,
                  sonarBaseUrl: env.SONAR_BASE_URL || "https://sonarcloud.io",
                  model: env.OMEGA_MODEL,
                  tirionModel: env.TIRION_BUILD_BASE_MODEL,
                  cycleIntervalMs: Number(env.CYCLE_INTERVAL_MS || 180_000),
                  maxFixesPerPr: Number(env.MAX_FIXES_PER_PR || 5),
                  excludePaths: env.EXCLUDE_PATHS || "(^|/)migrations?/|\\.sql$",
                },
                serverTime: new Date().toISOString(),
              });
            }
            case "/api/log": {
              const text = readText(env.LOG_FILE || "run.log") ?? "";
              const entries = text.split("\n").filter(Boolean).map((line, i) => {
                const m = /^\[([^\]]+)\] \[([A-Z]+)\] (.*)$/.exec(line);
                return m ? { i, ts: m[1], level: m[2], msg: m[3] } : { i, ts: null, level: "INFO", msg: line };
              });
              return send(entries.slice(-2000));
            }
            case "/api/report":
              return send({ markdown: readText("morning-report.md") });
            case "/api/diff": {
              const sha = url.searchParams.get("sha") ?? "";
              if (!/^[0-9a-f]{7,40}$/.test(sha)) return send({ error: "bad sha" }, 400);
              return send({ diff: await run("git", ["show", "--format=", "--patch", sha], env.TARGET_REPO_PATH) });
            }
            default:
              return send({ error: "not found" }, 404);
          }
        } catch (e) {
          send({ error: String(e) }, 500);
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), api()],
  server: { port: 5174, host: "127.0.0.1" },
});
