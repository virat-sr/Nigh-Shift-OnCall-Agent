# 🌙 Nocturne

**An overnight on-call engineer for your repo.** Nocturne watches CI, works through your SonarQube backlog one issue at a time, has an AI coding agent fix the code, rejects fixes that only game the rule, and saves its progress after every step. In the morning you get a draft pull request with one commit per fix, a morning report at 9 AM on the PR, in Slack and by email, and a live dashboard of everything it tried.

> Built for the [WeMakeDevs NightShift Hackathon](https://www.wemakedevs.org/hackathons/nightshift) with **Omega** (agent orchestration), **Tirion** (coding agent) and **SonarQube Cloud** (detection and validation).

---

## Table of contents

- [How it works](#how-it-works)
- [Architecture](#architecture)
- [One cycle, step by step](#one-cycle-step-by-step)
- [How state.json works](#how-statejson-works)
- [Safety rails](#safety-rails)
- [Models and free-tier fallbacks](#models-and-free-tier-fallbacks)
- [Dashboard](#dashboard)
- [Setup](#setup)
- [Configuration](#configuration)
- [Running it](#running-it)
- [Project layout](#project-layout)
- [CI failure simulator](#ci-failure-simulator)
- [Tools used](#tools-used)
- [Known limitations](#known-limitations)

---

## How it works

| Piece | Role |
|---|---|
| **SonarQube Cloud** | *The eyes.* Detects bugs, vulnerabilities and code smells, and reports project health before and after. |
| **Omega** (`@omega/core`) | *The judgement.* Runs the LLM agents (Watcher, Fixer, Reporter) that call tools, write Tirion's instructions and decide whether a change deserves a commit. |
| **Tirion** | *The hands.* A headless coding agent that reads the target repo and edits the code. |
| **Nocturne loop** (`src/index.ts`) | *The schedule.* Plain TypeScript: CI first, then one backlog issue, checkpoint, sleep, repeat. |

The idea: **SonarQube detects → the Omega Fixer briefs Tirion → Tirion edits → the Fixer reviews the diff → commit or skip → checkpoint.**

### Together: what neither could do alone

| Combination | What it gives |
|---|---|
| **SonarQube + Omega + Tirion** | A backlog that works itself: SonarQube supplies the exact issue, Omega picks up the job, Tirion fixes it. |
| **Omega + Tirion + Git** | Honest results. The loop compares Git before and after: a new commit means fixed, no commit means skipped, whatever the AI says. |
| **GitHub Actions + Omega + Tirion** | It can repair broken CI, including CI it broke itself (story below). |
| **Orchestrator + Omega + Tirion** | Crash recovery. Our TypeScript loop saves each step, stops any leftover Tirion process and restarts only the interrupted issue. |
| **Omega + SonarQube + Slack + email + GitHub** | The Reporter's write-up is posted on the PR and attached to the email, with the results in Slack. |

**The CI it broke itself:** while fixing a SonarQube issue, the agent added `--only-binary :all:` to a workflow command ([`0e15dfe`](https://github.com/virat-sr/formbricks-fork/commit/0e15dfe)). The unquoted colons made the workflow file invalid YAML, so GitHub Actions couldn't start it. The next morning the Watcher picked up the failed run, and the Fixer and Tirion quoted the command and committed the repair ([`08fe8fd`](https://github.com/virat-sr/formbricks-fork/commit/08fe8fd)).

## Architecture

Read it from left to right. The dotted arrow is the feedback loop: a fix that breaks CI comes back as new work.

![Nocturne architecture: SonarQube and GitHub Actions find problems, Omega agents decide, Tirion fixes, Git proves it, and Slack, email and a PR comment report it](docs/architecture.svg)

### Detailed view

The same system with every component and connection drawn in:

```mermaid
flowchart LR
    subgraph EXT["External services"]
        GH["GitHub<br/>fork + Actions CI"]
        SQ["SonarQube Cloud<br/>issues · metrics · quality gate"]
        LLM["LLM providers<br/>NVIDIA → Mistral → Gemini → OpenRouter"]
    end

    subgraph NS["Nocturne (Node 22 · TypeScript)"]
        LOOP["Orchestrator loop<br/>src/index.ts"]
        subgraph OMEGA["Omega agents"]
            W["🔍 Watcher<br/>diagnoses CI failures"]
            F["🛠 Fixer<br/>briefs Tirion · reviews diff · commits"]
            R["📊 Reporter<br/>morning report"]
        end
        TOOLS["Tools<br/>gh · git · SonarQube API · Tirion"]
        STATE[("state.json<br/>checkpoint")]
        LOG[("run.log")]
    end

    TIRION["⚙️ Tirion<br/>headless coding agent"]
    REPO[("Target repo clone<br/>formbricks fork")]
    DASH["🖥 Dashboard<br/>React + Vite :5174"]
    REPORT["morning-report.md"]
    subgraph DELIVER["Morning delivery (REPORT_AT)"]
        SLACK["💬 Slack<br/>bot or webhook"]
        MAIL["✉️ Email<br/>SMTP"]
        PRC["📝 Draft PR comment"]
    end

    LOOP --> W & F
    LOOP -- "at REPORT_AT and on exit" --> R
    W & F & R --> TOOLS
    W & F & R -. "model calls" .-> LLM
    TOOLS -- "gh run list / logs" --> GH
    TOOLS -- "issues, metrics" --> SQ
    TOOLS -- "fix_with_tirion" --> TIRION
    TIRION -. "model calls" .-> LLM
    TIRION -- "edits files" --> REPO
    TOOLS -- "git diff / commit" --> REPO
    LOOP -- "after every action" --> STATE
    LOOP --> LOG
    R --> REPORT
    REPORT -- "at REPORT_AT" --> SLACK & MAIL & PRC
    DASH -- "reads" --> STATE & LOG & REPO & REPORT
    DASH -- "live metrics" --> SQ
```

What the supporting parts do:

| Part | What it does | Connects to |
|---|---|---|
| **Orchestrator loop** (`src/index.ts`) | Runs the Watcher and Fixer every cycle, and the Reporter at `REPORT_AT` and on exit | The three agents, `state.json`, `run.log` |
| **Agent tools** (`src/tools/`) | The only way agents reach the outside world: `gh`, `git`, the SonarQube API and Tirion | GitHub, SonarQube Cloud, Tirion, the target repo clone |
| **`state.json`** | Checkpoint after every action, used to resume after a crash | Written by the loop, read by the dashboard |
| **`run.log`** | Timestamped log of everything the agents do | Written by the loop, read by the dashboard |
| **`morning-report.md`** | The Reporter's write-up | Sent to Slack, email and the draft PR |
| **LLM providers** | NVIDIA → Mistral → Gemini → OpenRouter, the next one used when one fails | All three agents and Tirion |
| **Dashboard** (React + Vite, `:5174`) | Read-only live view | `state.json`, `run.log`, `morning-report.md`, the target repo, SonarQube Cloud |

## One cycle, step by step

Every cycle handles **all new CI failures, then one SonarQube issue** (a rule not tried yet first, then highest severity), then sleeps for `CYCLE_INTERVAL_MS`.

```mermaid
sequenceDiagram
    autonumber
    participant L as Loop
    participant W as Watcher (Omega)
    participant F as Fixer (Omega)
    participant T as Tirion
    participant R as Target repo
    participant S as SonarQube

    L->>W: Any CI failures since last check?
    W->>W: gh run list / read logs → diagnose
    W-->>L: failures[] (each handed to Fixer)
    L->>L: Pick next pending issue (BLOCKER → INFO)
    L->>R: Record HEAD
    L->>F: Fix this issue
    F->>T: fix_with_tirion(rule, file, line, message)
    T->>R: Read code, apply patch
    F->>R: git diff
    alt Genuine improvement
        F->>R: git commit "fix(rule): message"
        F->>S: Check quality gate
    else False positive / gamed rule / Tirion failed
        F-->>L: Skipped, with the reason
    end
    L->>R: HEAD moved? → fixed, else skipped
    L->>R: Discard any uncommitted edits
    L->>L: Checkpoint state.json, sleep
```

Kill it at any moment (`Ctrl+C` or `kill -9`) and restart: it resumes from the next pending issue and never repeats finished work.

## How state.json works

`state.json` is the agent's memory. It is saved at every step, so a crash loses at most the one fix in progress.

### What's in it

| Field | What it's for |
|---|---|
| `runId`, `startedAt` | Identify the run. They stay the same across restarts, so it counts as one run. |
| `issues[]` | The whole to-do list (300+ entries in the current run): SonarQube issues plus CI failures |
| `lastCheckpoint` | When the file was last saved |
| `ciCheckedAt` | Where to continue looking for CI failures |
| `branch`, `prUrl`, `lastPushedSha` | Where fixes go, and the last commit pushed |
| `reportPublishedOn` | Stops the scheduled morning report from being sent twice in a day |
| `metrics.before` | SonarQube's numbers at the start of the run |

Each SonarQube issue has its rule, file, line, message and severity (a CI failure has just a message and severity), plus these fields as work happens:

| Field | Meaning |
|---|---|
| `status` | Where the issue is now (see the next table) |
| `step` | Last saved step: `1/3 claimed`, `2/3 Tirion fixing`, `3/3 committed` |
| `headAtStart` | The Git commit before work began. This is how a restart knows whether the fix landed. |
| `commit` | The commit that fixed it, or the earlier one that already covered it |
| `skipReason` | Why it was skipped |

### The five statuses

| Status | Meaning | In the success rate? |
|---|---|---|
| `pending` | Waiting | No |
| `in_progress` | Being fixed now, or interrupted by a crash | No |
| `fixed` | Git has a new commit for it | Yes, as a success |
| `skipped` | Tried, no good fix; or reversed in human review | Yes, as a failure |
| `resolved` | An earlier fix already covered it, so it needs no fix of its own | No |

For what happens on a restart, see **Crash and resume** under [Running it](#running-it).

## Safety rails

An overnight agent with write access to a codebase needs guard rails. Nocturne has these:

| Rail | What it prevents |
|---|---|
| **Protected paths** (`EXCLUDE_PATHS`, default SQL files and `migrations/`) | Editing applied database migrations. Unquoting `"Survey"` in Postgres breaks fresh installs and migration checksums, and SonarQube's PL/SQL rules flag exactly that. |
| **Outcome = a real commit** | The loop compares the target repo's `HEAD` before and after, rather than trusting how the agent words its answer. |
| **No rule-gaming** | The Fixer is told to skip, not commit, tautological assertions (`expect(true).toBe(true)`), suppression comments, fixes that drop useful behaviour or diagnostics, and false positives. |
| **Clean tree between issues** | Edits left by a skipped attempt are discarded, so one issue's half-fix never leaks into the next. |
| **Jittered retries** | A per-minute 429, a 5xx or an empty reply is retried on the same model with exponential backoff and random jitter; daily caps and missing plans move straight to the next model. |
| **Quota backoff** | When every model is out of quota, the issue goes back in the queue and the loop pauses about 15–20 min (jittered) instead of marking the backlog skipped. |
| **Checkpoint after every action** | A crash or `kill -9` loses at most the issue in flight. |
| **Local commits** | Fixes are committed in your local clone of the target repo. Nothing is pushed or merged automatically. |

## Models and free-tier fallbacks

Both the Omega agents and Tirion use an **ordered chain of models**. When a provider call fails (rate limit, no credits, retired model, outage), the next one is tried.

```mermaid
flowchart LR
    A["NVIDIA NIM<br/>nemotron-3-ultra<br/>~40 req/min free"] -->|fails| B["Mistral<br/>mistral-medium<br/>free plan"]
    B -->|fails| C["Gemini<br/>gemini-4-hydrogen<br/>20 req/day free"]
    C -->|fails| D["OpenRouter<br/>free models<br/>50 req/day"]
    D -->|all exhausted| E["Requeue issue<br/>pause 1h"]
```

Transient errors (per-minute 429s, overloads, empty replies) are retried on the same model with jittered exponential backoff before the chain moves on. A single Tirion fix can take 15–30 model requests and several hundred thousand input tokens, so per-day request caps run out fast. That's why a per-minute limit like NVIDIA's goes first.

## Dashboard

A live React dashboard for watching a run. It shows:
- the issue being worked on right now
- counts for fixed, skipped, already resolved and pending issues, plus the success rate (fixed out of fixed + skipped; issues an earlier fix already covered are left out)
- charts for backlog by severity, progress over time, and top open rules
- SonarQube health, before and now
- an expandable issue list with rule, file, skip reason, SonarQube and GitHub links, and the actual fix diff
- local fix commits with their diffs
- a filterable activity log
- the rendered morning report

It refreshes every 5 seconds, has light and dark themes, and reads everything locally. Secrets in `.env` never reach the browser.

```bash
npm run dashboard:install   # once
npm run dashboard           # http://127.0.0.1:5174
```

## Setup

### Prerequisites

- **Node.js 22.18+.** The repo pins it in `.nvmrc`, so `nvm use` picks it up.
- **pnpm**, to build Omega.
- **GitHub CLI** (`gh`), authenticated with `gh auth login` or a `GH_TOKEN` in `.env`.
- **[Tirion](https://fandf.co/4fYVui1)** on your `PATH`.
- A **[SonarQube Cloud](https://www.sonarsource.com/products/sonarqube/cloud/signup-free/)** project for your target repo.
- At least one LLM API key. Every provider in the default chain has a free tier.

### 1. Clone and build

```bash
git clone https://github.com/virat-sr/Nocturne.git nocturne
cd nocturne && nvm use

# Omega lives next to this repo (package.json points at ../omega/packages/core)
git clone --depth 1 https://github.com/future-agi/omega.git ../omega
(cd ../omega && pnpm install --frozen-lockfile && pnpm build)

npm install
```

`setup-mac.sh` does the same thing and also clones a target repo.

### 2. Target repo

Fork the repo you want Nocturne to look after, clone **your fork** (so commits belong to you), and import it into SonarQube Cloud.

```bash
git clone https://github.com/<you>/<fork>.git ../formbricks
```

### 3. Configure

```bash
cp .env.example .env    # then fill it in, see Configuration below
```

### 4. Point Tirion at your models

```bash
# Example: NVIDIA NIM as Tirion's main model, via the OpenAI-compatible preset
cat >> ~/.tirion/config/user-settings.toml <<'EOF'

[provider_profiles.openai_compatible]
base_url = "https://integrate.api.nvidia.com/v1"
EOF
echo "$NVIDIA_API_KEY"  | tirion auth set openai_compatible
echo "$MISTRAL_API_KEY" | tirion auth set mistral       # optional fallbacks
echo "$GEMINI_API_KEY"  | tirion auth set google
echo "$OPENROUTER_API_KEY" | tirion auth set openrouter
```

Optional: `tirion vortex setup --cloud eu --organization <org> --project <key> < token.txt` connects Tirion to SonarQube directly. The organization has to have Vortex enabled.

### 5. Verify

```bash
npx tsc --noEmit                      # typecheck
node --import tsx src/self-test.ts    # checkpoint/resume self-test
gh run list --repo <you>/<fork>       # GitHub access
tirion vortex status                  # optional
```

## Configuration

All settings live in `.env`, which is gitignored. `.env.example` lists them all.

| Variable | Purpose |
|---|---|
| `SONAR_TOKEN`, `SONAR_ORG`, `SONAR_PROJECT`, `SONAR_BASE_URL` | SonarQube Cloud access and project |
| `GITHUB_REPO` | Target fork, as `owner/name` |
| `GH_TOKEN` | Optional: token for `gh` if you haven't run `gh auth login` |
| `TARGET_REPO_PATH` | Absolute path to your local clone of the fork |
| `OMEGA_MODEL` | Main model for the Omega agents, e.g. `openai:nvidia/nemotron-3-ultra-550b-a55b` |
| `OPENAI_BASE_URL`, `OPENAI_API_KEY` | Point Omega's `openai:` route at any OpenAI-compatible endpoint (e.g. NVIDIA NIM) |
| `OMEGA_FALLBACK_MODELS` | Comma-separated models the agents try in order when the main one fails |
| `TIRION_BIN` | Tirion binary (default `tirion`) |
| `TIRION_BUILD_PROVIDER_PROFILE`, `TIRION_BUILD_BASE_MODEL` | Tirion's main provider profile and model |
| `TIRION_FALLBACKS` | Comma-separated `profile/model` entries Tirion tries in order |
| `TIRION_FULL_ACCESS_AVAILABLE` | Must be `1`: Nocturne runs Tirion with `--access full`, limited to the target repo |
| `NVIDIA_API_KEY`, `MISTRAL_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY` | Provider keys (Omega reads them directly) |
| `CYCLE_INTERVAL_MS` | Time between cycles (default 3 min; 15 min suits free tiers) |
| `TIRION_TIMEOUT_MS` | Time limit for one Tirion fix (default 5 min) |
| `MAX_TIRION_ATTEMPTS` | Tirion calls allowed per issue before it's skipped (default 2), so one hard issue can't eat the night |
| `PUSH_BRANCH` | `true` (default): push each fix to the run's branch and keep one draft PR. `false`: local commits only |
| `BRANCH_PREFIX` | Branch name prefix (default `nocturne/`, giving `nocturne/<date>`) |
| `SLACK_BOT_TOKEN`, `SLACK_CHANNEL` | Slack bot token (`xoxb-…`, needs the `chat:write` scope) and the channel to post the morning report in (`#name` or channel ID). Invite the bot to the channel first: `/invite @your-bot` |
| `SLACK_WEBHOOK_URL` | Alternative to the bot token: a Slack incoming webhook for one channel |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, `MAIL_TO` | Email delivery over SMTP (Gmail: `smtp.gmail.com`, port 465, an App Password). `MAIL_TO` takes a comma-separated list |
| `REPORT_AT` | Local time to publish the full morning report on the PR (default `08:00`; `off` disables it) |
| `ISSUE_ORDER` | `diverse` (default): prefer rules not attempted yet, then severity, so a night covers many kinds of issues. `severity`: strict severity order |
| `EXCLUDE_PATHS` | Regex of paths that must never be edited (default SQL files and migration directories) |
| `QUOTA_BACKOFF_MS`, `QUOTA_BACKOFF_JITTER_MS` | Pause when every model is out of quota: 15 min plus up to 5 min of random jitter (defaults) |
| `RETRY_MAX_ATTEMPTS`, `RETRY_BASE_MS`, `RETRY_JITTER_MS` | Same-model retries for transient failures (429 per-minute, 5xx, empty replies): 3 retries at 5s·2ⁿ plus up to 5s jitter (defaults) |
| `STATE_FILE`, `LOG_FILE` | Default `state.json`, `run.log` |

## Running it

```bash
npm start            # run the agent (Ctrl+C to stop; writes morning-report.md on exit)
npm run night        # same, wrapped in macOS `caffeinate` so the Mac doesn't idle-sleep mid-run
npm run dashboard    # in another terminal: http://127.0.0.1:5174
npm run report       # write morning-report.md from state.json now (safe while the agent runs)
npm run report -- --publish   # push fixes, open the draft PR if needed, post the report on it, send it to Slack/email
npm run report -- --test-notify   # send the current report to Slack/email to check your settings
npm run report:preview        # write runs/preview/email.html and slack.json without sending anything
```

**Where the fixes and the report go:**
- **Fixes:** each fix is committed in the target repo, then pushed to a branch for the run, such as `nocturne/2026-12-22`. The push never touches `main`. On the first push the agent opens **one draft PR** for the run and keeps adding to it. A failed push only logs a warning; the commit stays local and is pushed next cycle, or on the next start after a crash.
- **Morning report:** `morning-report.md` is rewritten after every cycle with a plain summary, so a report exists even after a hard crash. At `REPORT_AT` (default 08:00, local time) the Omega reporter agent writes the full report, posts it as a comment on the run's PR, sends it to **Slack** (bot token or webhook) and **email** (SMTP) if configured, as designed layouts built from the run's data (summary tiles, every fix grouped by severity with its file and a clickable commit link, every skipped issue with its reason, the backlog left, and a button to the PR; the email attaches the reporter agent's full write-up), and saves a dated copy in `runs/`. It also writes the full report on Ctrl+C. To publish at any other time, run `npm run report -- --publish`.

**Overnight on a Mac:** use `npm run night` and keep the Mac plugged in with the lid open (or an external display attached). A sleeping Mac pauses the agent; closing the lid on battery forces sleep even with `caffeinate`.

**Crash and resume (demo):** each issue moves through saved steps (`1/3 claimed` → `2/3 Tirion fixing` → `3/3 committed`), each checkpointed to `state.json` before it starts. Kill the agent any way you like in the middle of a fix: Ctrl+C, closing the terminal, or `kill -9`. On the next start it:
- stops any Tirion process the crashed run left behind
- reports `Found interrupted issue … at step 2/3 Tirion fixing`
- if Tirion had already committed the fix, counts it as fixed instead of redoing it
- otherwise discards the half-made edits and redoes only that issue
- never touches finished issues and doesn't re-scan the backlog

**Pull-the-plug test:** start it, let it handle an issue or two, `kill -9` it, then run `npm start` again. It resumes from the next pending issue. `src/self-test.ts` checks the same logic offline.

Review the night's work in the dashboard's **Commits** tab, or with `git log origin/main..HEAD` in the target repo, and push the commits you want to keep.

### Unattended run log

- [`runs/2026-12-22-to-23-full-run.log`](runs/2026-12-22-to-23-full-run.log): the full timestamped log, 11h 43m of agent work over 18 sessions.
- [`runs/2026-12-23-unattended-run.log`](runs/2026-12-23-unattended-run.log): one continuous session.
- [`runs/README.md`](runs/README.md): every session with its start, end, cycles and commits.

## Project layout

```
src/
  index.ts            orchestrator loop: CI → one issue → checkpoint → sleep; report on exit
  config.ts           .env loader and settings
  agents/
    watcher.ts        Omega agent: finds and diagnoses failed CI runs
    fixer.ts          Omega agent: briefs Tirion, reviews the diff, commits or skips
    reporter.ts       Omega agent: writes morning-report.md
  tools/
    omega-tools.ts    tools exposed to the agents (CI, git, SonarQube, Tirion)
    tirion.ts         headless Tirion runner with model fallbacks
    run-agent.ts      Omega runAgent with model fallbacks
    sonarqube.ts      SonarQube Cloud API (issues, metrics, quality gate)
    github.ts         gh CLI and git helpers
    state.ts          checkpointed run state (state.json)
    logger.ts         run.log
  self-test.ts        offline checkpoint/resume test
dashboard/            React + Vite + Recharts dashboard with a local read-only API
simulator/            GitHub Actions workflow that introduces known issues for demos
```

## CI failure simulator

For demos, `simulator/nocturne-simulator.yml` is a GitHub Actions workflow that pushes a commit with a known issue every 30 minutes, standing in for "someone pushed bad code at 3 a.m." Nocturne's detection, diagnosis and fix are real and autonomous; the simulator only supplies the problems. To use it, copy the workflow into the target repo's `.github/workflows/`.

## Tools used

| Tool | What it does here |
|---|---|
| **Tirion** (Sonar's coding agent) | Makes every code change: the Fixer agent hands each CI failure or SonarQube issue to `tirion --prompt … --access full`. Tirion also fixed this repo's own SonarQube bugs and vulnerabilities (commit `87118ac`; its changes were reviewed and two mistakes corrected, as the commit message explains). |
| **Omega** (Future AGI) | Runs the three agents (Watcher, Fixer, Reporter), their tools, and model calls. |
| **SonarQube Cloud** | Source of the issue backlog and the quality gate, for both the target fork and this repo. |
| **Claude Code** (Anthropic) | AI pair-programmer used to write most of the orchestration code, the dashboard, the setup scripts and this README, and to review the agent's overnight commits. |
| **Models** | NVIDIA NIM free tier (Nemotron 3 Ultra for Omega, Poolside Laguna XS for Tirion), with fallbacks to Mistral, Gemini and OpenRouter free tiers. |

## Known limitations

- **Free models make weaker fixes.** Large open models catch obvious false positives, but they sometimes produce clumsy changes. Review commits before pushing.
- **One issue per cycle.** At the default 5-minute cycles that's up to about 12 attempts an hour, fewer when Tirion takes longer. Shorter cycles burn through free quotas faster.
- **One PR per run, not per fix.** All of a night's fixes land in one draft PR. Reviewers drop the commits they don't want before merging.
- **Reporter accuracy.** The morning report is written by an LLM from the run summary. Treat severities and metric commentary as a summary, and check the dashboard for exact data.

## License

[MIT](LICENSE)
