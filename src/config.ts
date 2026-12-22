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
  // Used when the primary model's provider call fails (rate limit, no credits, outage)
  omegaFallbackModel: env.OMEGA_FALLBACK_MODEL ?? "",

  // Run config
  cycleIntervalMs: Number(env.CYCLE_INTERVAL_MS ?? 180_000), // 3 min between cycles
  tirionTimeoutMs: Number(env.TIRION_TIMEOUT_MS ?? 300_000), // 5 min per fix
  maxFixesPerPr: Number(env.MAX_FIXES_PER_PR ?? 5),
  // Files the agent must never edit. Applied DB migrations are immutable:
  // "fixing" style issues in them breaks fresh installs and migration checksums.
  excludePaths: new RegExp(env.EXCLUDE_PATHS ?? String.raw`(^|/)migrations?/|\.sql$`),
  stateFile: env.STATE_FILE ?? "state.json",
  logFile: env.LOG_FILE ?? "run.log",
};
