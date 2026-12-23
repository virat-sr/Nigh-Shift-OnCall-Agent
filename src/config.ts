import { readFileSync } from "node:fs";
import { env } from "node:process";

// Load .env file if it exists (Node 22+ has --env-file but this is more portable)
try {
  const lines = readFileSync(".env", "utf-8").split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!env[key]) env[key] = val; // don't overwrite existing env vars
  }
} catch {
  // No .env file — use env vars directly
}

function list(v: string | undefined): string[] {
  return (v ?? "").split(",").map(x => x.trim()).filter(Boolean);
}

export const config = {
  // SonarQube Cloud
  sonarToken: env.SONAR_TOKEN ?? "",
  sonarOrg: env.SONAR_ORG ?? "",
  sonarProject: env.SONAR_PROJECT ?? "",
  sonarBaseUrl: env.SONAR_BASE_URL ?? "https://sonarcloud.io",

  // GitHub
  githubRepo: env.GITHUB_REPO ?? "", // "owner/repo"
  githubToken: env.GITHUB_TOKEN ?? "", // or use gh CLI auth

  // Tirion
  tirionBin: env.TIRION_BIN ?? "tirion",
  targetRepoPath: env.TARGET_REPO_PATH ?? "", // local path to forked repo

  // Omega model
  omegaModel: env.OMEGA_MODEL ?? "openrouter:anthropic/claude-sonnet-5.6",
  // Tried in order when the primary model's provider call fails (rate limit, no credits, outage)
  omegaFallbackModels: list(env.OMEGA_FALLBACK_MODELS ?? env.OMEGA_FALLBACK_MODEL),
  // Tirion fallbacks as "profile/model" entries, e.g. "mistral/mistral-medium-latest"
  tirionFallbacks: list(env.TIRION_FALLBACKS ?? (env.TIRION_FALLBACK_PROVIDER_PROFILE && env.TIRION_FALLBACK_BASE_MODEL
    ? `${env.TIRION_FALLBACK_PROVIDER_PROFILE}/${env.TIRION_FALLBACK_BASE_MODEL}` : undefined))
    .map(entry => ({ profile: entry.slice(0, entry.indexOf("/")), model: entry.slice(entry.indexOf("/") + 1) }))
    .filter(f => f.profile && f.model),

  // Run config
  cycleIntervalMs: Number(env.CYCLE_INTERVAL_MS ?? 180_000), // 3 min between cycles
  tirionTimeoutMs: Number(env.TIRION_TIMEOUT_MS ?? 300_000), // 5 min per fix
  maxTirionAttemptsPerIssue: Number(env.MAX_TIRION_ATTEMPTS ?? 2), // stop one hard issue eating the night
  maxIssuesPerFix: Number(env.MAX_ISSUES_PER_FIX ?? 8), // same rule + same file go to Tirion as one job
  maxFixesPerPr: Number(env.MAX_FIXES_PER_PR ?? 5),
  // "diverse": prefer rules not attempted yet (good for demos); "severity": strict severity order
  // Publishing: push each fix to a branch, keep one draft PR per run, post the report there
  pushBranch: (env.PUSH_BRANCH ?? "true") !== "false",
  branchPrefix: env.BRANCH_PREFIX ?? "nightshift/",
  reportAt: env.REPORT_AT ?? "08:00", // local time; "" or "off" disables the scheduled publish
  issueOrder: env.ISSUE_ORDER ?? "diverse",
  quotaBackoffMs: Number(env.QUOTA_BACKOFF_MS ?? 900_000), // pause when every model is out of quota (+ jitter)
  quotaBackoffJitterMs: Number(env.QUOTA_BACKOFF_JITTER_MS ?? 300_000),
  // Same-model retries for transient failures (429 per-minute, 5xx, empty replies)
  retryMaxAttempts: Number(env.RETRY_MAX_ATTEMPTS ?? 3),
  retryBaseMs: Number(env.RETRY_BASE_MS ?? 5_000),
  retryJitterMs: Number(env.RETRY_JITTER_MS ?? 5_000),
  // Files the agent must never edit. Applied DB migrations are immutable:
  // "fixing" style issues in them breaks fresh installs and migration checksums.
  excludePaths: new RegExp(env.EXCLUDE_PATHS ?? String.raw`(^|/)migrations?/|\.sql$`),
  stateFile: env.STATE_FILE ?? "state.json",
  logFile: env.LOG_FILE ?? "run.log",
};
