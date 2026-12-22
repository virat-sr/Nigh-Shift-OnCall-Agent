import { execFile } from "node:child_process";
import { config } from "../config.js";
import { log } from "./logger.js";

export interface TirionResult {
  success: boolean;
  output: string;
  exitCode: number;
}

/** Invoke Tirion headlessly to fix an issue */
export function invokeTirion(prompt: string): Promise<TirionResult> {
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
      env: { ...process.env },
    }, (error, stdout, stderr) => {
      if (error) {
        const code = (error as NodeJS.ErrnoException & { code?: number | string }).code;
        // Timeout or crash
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
