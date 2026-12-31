import type { Bridge } from "../api/schema";
import { restoreSession, type ModelComponent, type ModelSession } from "../modeling/engine";

/** Restore arbitrary imported parameter models without replacing them with sample geometry. */
export function prepareTaskSession(bridge: Bridge, raw: string | null, inputs?: ModelComponent[]): ModelSession {
  const loaded = restoreSession(raw, bridge, inputs);
  return { ...loaded, stage: 6, tick: 5, status: "completed" };
}
