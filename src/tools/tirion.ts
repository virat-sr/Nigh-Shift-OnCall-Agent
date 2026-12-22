import { execFile, type ChildProcess } from "node:child_process";

/** Tirion processes currently running, so a shutdown can stop them instead of orphaning them. */
const activeChildren = new Set<ChildProcess>();
let stoppingForShutdown = false;
export function killActiveTirion(): number {
  stoppingForShutdown = true;
  for (const c of activeChildren) c.kill("SIGTERM");
  return activeChildren.size;
}
import { config } from "../config.js";
import { log } from "./logger.js";

export interface TirionResult {
  success: boolean;
  output: string;
  exitCode: number;
}

/** Provider failures worth retrying on another model (not code or task failures). */
const PROVIDER_FAILURE = /provider request failed|rate.?limit|\b(402|429|5\d\d)\b|Payment Required|no provider is configured/i;

/** Invoke Tirion headlessly to fix an issue; on a provider failure, try each TIRION_FALLBACKS entry in order. */
export async function invokeTirion(prompt: string): Promise<TirionResult> {
  let result = await invokeTirionOnce(prompt, {});
  for (const fb of config.tirionFallbacks) {
    if (result.success || !PROVIDER_FAILURE.test(result.output)) return result;
    log("WARN", `Tirion: provider failed, trying ${fb.profile}/${fb.model}`);
    result = await invokeTirionOnce(prompt, { TIRION_BUILD_PROVIDER_PROFILE: fb.profile, TIRION_BUILD_BASE_MODEL: fb.model });
  }
  return result;
}

function invokeTirionOnce(prompt: string, envOverride: Record<string, string>): Promise<TirionResult> {
  return new Promise((resolve) => {
    const args = [
      "--prompt", prompt,
      "--cd", config.targetRepoPath,
      "--format", "result-json",
      "--access", "full",
    ];

    log("INFO", `Tirion: invoking with prompt: ${prompt.slice(0, 120)}...`);

    const child = execFile(config.tirionBin, args, {
      timeout: config.tirionTimeoutMs,
      maxBuffer: 10 * 1024 * 1024, // 10MB
      env: { ...process.env, ...envOverride },
    }, (error, stdout, stderr) => {
      if (error) {
        const code = (error as NodeJS.ErrnoException & { code?: number | string }).code;
        // Timeout or crash
        if (stoppingForShutdown) {
          log("INFO", "Tirion: stopped because the agent is shutting down");
          resolve({ success: false, output: "Stopped for shutdown", exitCode: 1 });
          return;
        }
        if (code === "ETIMEDOUT" || error.killed) {
          log("WARN", `Tirion: timed out after ${config.tirionTimeoutMs}ms`);
          resolve({ success: false, output: "Timed out", exitCode: 1 });
          return;
        }
        log("WARN", `Tirion: exited with error: ${stderr || error.message}`);
        resolve({ success: false, output: stderr || error.message, exitCode: 1 });
        return;
      }

      // Parse result-json output
      try {
        const result = JSON.parse(stdout);
        const success = result.success !== false && result.error == null;
        log(success ? "FIX" : "SKIP", `Tirion: ${success ? "fix applied" : "could not fix"}`);
        resolve({ success, output: stdout, exitCode: 0 });
      } catch {
        // Not JSON — treat raw stdout as success if exit 0
        log("FIX", "Tirion: completed (non-JSON output)");
        resolve({ success: true, output: stdout, exitCode: 0 });
      }
    });

    activeChildren.add(child);
    child.on("exit", () => activeChildren.delete(child));

    // Log stderr in real-time for debugging
    child.stderr?.on("data", (chunk: Buffer) => {
      const line = chunk.toString().trim();
      if (line) log("INFO", `Tirion stderr: ${line}`);
    });
  });
}

/** Ask Tirion a question (read-only mode) */
export function askTirion(question: string): Promise<string> {
  return new Promise((resolve) => {
    execFile(config.tirionBin, [
      "--prompt", question,
      "--cd", config.targetRepoPath,
      "--mode", "ask",
    ], {
      timeout: 60_000,
      env: { ...process.env },
    }, (error, stdout) => {
      resolve(error ? `Error: ${error.message}` : stdout);
    });
  });
}
