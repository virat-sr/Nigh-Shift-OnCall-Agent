import { runAgent } from "@omega/core";
import { config } from "../config.js";
import { log } from "./logger.js";

type AgentDef = Parameters<typeof runAgent>[0];

/**
 * Run an agent on the primary model; if the provider call fails (rate limit,
 * no credits, model retired, outage), retry once on OMEGA_FALLBACK_MODEL.
 */
export async function runAgentWithFallback(def: AgentDef, input: string): ReturnType<typeof runAgent> {
  try {
    return await runAgent(def, input);
  } catch (err) {
    const fallback = config.omegaFallbackModel;
    const spec = (def as unknown as { spec?: { model?: string; id?: string } }).spec;
    if (!fallback || !spec || spec.model === fallback) throw err;
    log("WARN", `Agent ${spec.id}: ${spec.model} failed (${String((err as Error)?.message ?? err).slice(0, 160)}); retrying on ${fallback}`);
    const fallbackDef = { ...def, spec: { ...spec, model: fallback } } as unknown as AgentDef;
    return await runAgent(fallbackDef, input);
  }
}
