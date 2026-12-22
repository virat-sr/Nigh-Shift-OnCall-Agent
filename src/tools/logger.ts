import { appendFileSync } from "node:fs";
import { config } from "../config.js";

export function log(level: "INFO" | "WARN" | "ERROR" | "FIX" | "SKIP", message: string) {
  const ts = new Date().toISOString();
  const line = `[${ts}] [${level}] ${message}\n`;
  process.stdout.write(line);
  try {
    appendFileSync(config.logFile, line);
  } catch {
    // first-run, file doesn't exist yet — fine
  }
}
