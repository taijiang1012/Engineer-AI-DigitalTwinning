import type { Bridge } from "../api/schema";
import { initialSession, sessionSchema, type ModelComponent, type ModelSession } from "../modeling/engine";

/** Restore arbitrary imported parameter models without replacing them with sample geometry. */
export function prepareTaskSession(bridge: Bridge, raw: string | null, inputs?: ModelComponent[]): ModelSession {
  const base = initialSession(bridge);
  let loaded: ModelSession = inputs?.length ? { ...base, components: inputs, selected: inputs[0].id } : base;
  try {
    const parsed = sessionSchema.parse(JSON.parse(raw || "null"));
    if (parsed.bridgeId === bridge.id && parsed.components.some((c) => c.id === parsed.selected)) loaded = parsed;
  } catch { /* The original imported inputs remain the fallback. */ }
  return { ...loaded, stage: 6, tick: 5, status: "completed" };
}
