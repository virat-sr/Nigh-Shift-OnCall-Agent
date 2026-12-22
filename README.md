# 🌙 NightShift On-Call

**Autonomous overnight CI guardian + code health agent.**

An Omega agent team that acts as your overnight on-call engineer. It monitors CI for failures, fixes code quality issues via Tirion, validates every fix through SonarQube, and generates a morning report. You wake up to PRs ready for review.

> Built for the [WeMakeDevs NightShift Hackathon](https://www.wemakedevs.org/hackathons/nightshift)

## Architecture

```
Omega Orchestrator (priority-based loop, checkpointed)
│
│  Every cycle (3 min):
│
│  ┌─ HIGH PRIORITY ─────────────────────────────────────────┐
│  │  🔍 Watcher Agent → GitHub Actions API                  │
│  │     Failed CI run? → Read logs → Diagnose root cause     │
│  │     → Fixer Agent → Tirion fixes code                    │
│  │     → SonarQube validates (Vortex) → Commit              │
│  └─────────────────────────────────────────────────────────-┘
│
│  ┌─ LOW PRIORITY ──────────────────────────────────────────┐
│  │  📋 SonarQube Backlog → Next issue by severity           │
│  │     → Fixer Agent → Tirion fixes code                    │
│  │     → SonarQube validates (Vortex) → Commit              │
│  └─────────────────────────────────────────────────────────-┘
│
│  💾 Checkpoint after every action (pull-the-plug safe)
│
└─ 📊 Reporter Agent → morning-report.md
```

### Agents

| Agent | Role | Omega Pattern |
|-------|------|--------------|
| **Watcher** | Monitors GitHub Actions for CI failures, reads logs, diagnoses root cause | `runAgent` with CI tools |
| **Fixer** | Invokes Tirion to fix issues, validates via SonarQube, commits clean fixes | `runAgent` with Tirion + git tools |
| **Reporter** | Generates morning report with metrics, fixed/skipped issues, recommendations | `runAgent` with SonarQube metrics tools |

### Tool Synergy

- **Omega** = the brain (orchestrates, decides, recovers from crashes)
- **Tirion** = the hands (writes code fixes, validates via Vortex/SonarQube)
- **SonarQube** = the eyes (detects issues AND gates every fix)

The loop: **SonarQube detects → Omega triages → Tirion fixes → SonarQube validates → nothing merges dirty.**

## Setup

### Prerequisites

- Node.js 22.18+
- [Tirion](https://fandf.co/4fYVui1) installed and configured
- [Omega](https://github.com/future-agi/omega) cloned and built
- [SonarQube Cloud](https://www.sonarsource.com/products/sonarqube/cloud/signup-free/) account
- GitHub CLI (`gh`) authenticated
- An LLM API key (OpenRouter, OpenAI, Anthropic, or Ollama for local)

### Quick Start

```bash
# 1. Clone this project
git clone <this-repo>
cd nightshift-oncall

# 2. Install dependencies
npm install

# 3. Configure environment
cp .env.example .env
# Edit .env with your tokens and paths

# 4. Configure Tirion + Vortex (SonarQube integration)
tirion vortex setup --cloud eu --organization <org> --project <project>
tirion vortex status  # should exit 0

# 5. Run the agent
npm start
```

### Environment Variables

| Variable | Description |
|----------|-------------|
| `SONAR_TOKEN` | SonarQube Cloud API token |
| `SONAR_ORG` | SonarQube organization key |
| `SONAR_PROJECT` | SonarQube project key |
| `GITHUB_REPO` | Target repo (owner/name) |
| `TARGET_REPO_PATH` | Local path to the cloned target repo |
| `OMEGA_MODEL` | LLM model string (e.g., `openrouter:anthropic/claude-sonnet-5.6`) |
| `TIRION_BIN` | Path to Tirion binary (default: `tirion`) |
| `TIRION_BUILD_PROVIDER_PROFILE` / `TIRION_BUILD_BASE_MODEL` | Provider and model Tirion uses (e.g. `openrouter` / `anthropic/claude-sonnet-5.6`); store the key with `tirion auth set openrouter` |
| `OMEGA_FALLBACK_MODEL` | Optional: model the agents retry on when the primary provider fails (e.g. `gemini:gemini-4-hydrogen`, needs `GEMINI_API_KEY`) |
| `TIRION_FALLBACK_PROVIDER_PROFILE` / `TIRION_FALLBACK_BASE_MODEL` | Optional: provider and model Tirion retries on when its primary provider fails |
| `GH_TOKEN` | Optional: token for the `gh` CLI if you haven't run `gh auth login` |

## How It Works

1. **Startup**: Loads checkpoint (or starts fresh). Scans SonarQube for baseline metrics and issue backlog.
2. **Priority Loop** (every 3 minutes):
   - **HIGH**: Checks GitHub Actions for new CI failures → reads failure logs → diagnoses → hands to Tirion → validates → commits
   - **LOW**: Picks next SonarQube issue by severity → hands to Tirion → validates → commits
3. **Checkpoint**: State saved after every action. Kill with Ctrl+C → restart → resumes from last checkpoint.
4. **Morning Report**: On exit, generates `morning-report.md` with summary, metrics, and recommendations.

## Dashboard

A live React dashboard for watching a run: KPIs, backlog-by-severity and progress charts, top SonarQube rules, before/now code-health metrics, an expandable issue list (rule, file, skip reason, links to SonarQube/GitHub, the fix diff), unpushed fix commits with diffs, a filterable activity log, and the rendered morning report. It refreshes every 5 seconds and reads `state.json`, `run.log` and the target repo locally.

```bash
npm run dashboard:install   # once
npm run dashboard           # http://127.0.0.1:5174
```

## CI Failure Simulator

For the demo run, a GitHub Actions workflow (`simulator/nightshift-simulator.yml`) pushes commits with intentional issues every 30 minutes, simulating "developer pushes bad code at 3am." The agent autonomously detects and fixes these.

**This is a disclosed demo harness.** The simulator introduces controlled issues; the agent's detection, diagnosis, and fix are real and autonomous.

To enable: copy `simulator/nightshift-simulator.yml` to `.github/workflows/` in the target repo.

## Pull-the-Plug Test

The agent checkpoints after every action to `state.json`. To test crash recovery:

1. Start the agent: `npm start`
2. Wait for 2-3 issues to be processed
3. Kill the process: `Ctrl+C` (or `kill -9`)
4. Restart: `npm start`
5. Observe: resumes from the next unprocessed issue, doesn't repeat completed work

## Target Repository

This agent runs against a fork of [Formbricks](https://github.com/formbricks/formbricks) (13.4k ⭐) — a real open-source survey platform with real bugs filed by real users. No fake issues were added to the existing codebase.

## Tech Stack

- **Omega** (`@omega/core`) — Agent orchestration, tool definitions, multi-agent coordination
- **Tirion** — AI coding agent with SonarQube integration (Vortex)
- **SonarQube Cloud** — Code quality analysis and gating
- **GitHub Actions** — CI/CD monitoring
- **TypeScript** — Agent implementation
- **Node.js 22+** — Runtime

## License

MIT
