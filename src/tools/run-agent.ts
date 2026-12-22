import { runAgent } from "@omega/core";
import { config } from "../config.js";
import { log } from "./logger.js";

type AgentDef = Parameters<typeof runAgent>[0];

/**
 * Run an agent on the primary model; if the provider call fails (rate limit,
 * no credits, model retired, outage), try each OMEGA_FALLBACK_MODELS entry in order.
 */
export async function runAgentWithFallback(def: AgentDef, input: string): ReturnType<typeof runAgent> {
  const spec = (def as unknown as { spec?: { model?: string; id?: string } }).spec;
  const chain = [spec?.model, ...config.omegaFallbackModels.filter(m => m !== spec?.model)];
  let lastErr: unknown;

  for (const [i, model] of chain.entries()) {
    const attempt = i === 0 || !spec ? def : ({ ...def, spec: { ...spec, model } } as unknown as AgentDef);
    try {
      return await runAgent(attempt, input);
    } catch (err) {
      lastErr = err;
      if (!spec) break;
      const next = chain[i + 1];
      log("WARN", `Agent ${spec.id}: ${model} failed (${String((err as Error)?.message ?? err).slice(0, 160)})${next ? `; trying ${next}` : "; no models left"}`);
    }
  }
  throw lastErr;
}
