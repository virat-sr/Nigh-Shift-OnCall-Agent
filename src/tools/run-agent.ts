import { runAgent } from "@omega/core";
import { config } from "../config.js";
import { log } from "./logger.js";

type AgentDef = Parameters<typeof runAgent>[0];

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Per-day caps, missing plans and bad credentials won't recover by waiting: move to the next model. */
function isHardQuota(msg: string): boolean {
  return /per.?day|daily|free-models-per-day|requests per day|RESOURCE_EXHAUSTED|\b402\b|Payment Required|subscription|\b401\b|\b403\b|\b404\b|no longer available/i.test(msg);
}

/** Per-minute rate limits, overloads and flaky empty replies usually clear within seconds. */
function isTransient(msg: string): boolean {
  return !isHardQuota(msg) && /\b429\b|rate.?limit|too many requests|\b5\d\d\b|overloaded|high demand|timeout|ECONNRESET|ETIMEDOUT|no user-visible content/i.test(msg);
}

/** Exponential backoff with full jitter: base * 2^attempt plus up to `config.retryJitterMs` random ms. */
export function backoffMs(attempt: number): number {
  return config.retryBaseMs * 2 ** attempt + Math.floor(Math.random() * config.retryJitterMs);
}

/**
 * Run an agent on the primary model. Transient failures (429 per-minute limits, 5xx, empty replies)
 * are retried on the same model with jittered exponential backoff; hard failures (daily quota, no
 * plan, retired model) move straight to the next OMEGA_FALLBACK_MODELS entry.
 */
export async function runAgentWithFallback(def: AgentDef, input: string): ReturnType<typeof runAgent> {
  const spec = (def as unknown as { spec?: { model?: string; id?: string } }).spec;
  const chain = [spec?.model, ...config.omegaFallbackModels.filter(m => m !== spec?.model)];
  let lastErr: unknown;

  for (const [i, model] of chain.entries()) {
    const attemptDef = i === 0 || !spec ? def : ({ ...def, spec: { ...spec, model } } as unknown as AgentDef);
    for (let attempt = 0; ; attempt++) {
      try {
        return await runAgent(attemptDef, input);
      } catch (err) {
        lastErr = err;
        if (!spec) throw err;
        const msg = String((err as Error)?.message ?? err);
        if (isTransient(msg) && attempt < config.retryMaxAttempts) {
          const wait = backoffMs(attempt);
          log("WARN", `Agent ${spec.id}: ${model} transient failure (${msg.slice(0, 120)}); retry ${attempt + 1}/${config.retryMaxAttempts} in ${Math.round(wait / 1000)}s`);
          await sleep(wait);
          continue;
        }
        const next = chain[i + 1];
        log("WARN", `Agent ${spec.id}: ${model} failed (${msg.slice(0, 160)})${next ? `; trying ${next}` : "; no models left"}`);
        break;
      }
    }
  }
  throw lastErr;
}
