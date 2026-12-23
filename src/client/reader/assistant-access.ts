import type { QualityRecord } from "../../shared/assistant-quality";
import { probe, type AssistantModel } from "../../shared/score-assistant";
import { request, type Source } from "./assistant-request";

export type Access = typeof probe._output & { page: number };

export async function inspect(target: Source, signal: AbortSignal, quality?: QualityRecord) {
  const current = probe.parse(await request(target, signal, {}, undefined, quality));
  return { ...current, page: target.page };
}

// A changed vault means a different membership, score version or key.
// Only a successful probe in the same vault may carry a draft forward.
export function accessChange(prior: Access, current: Access, model?: AssistantModel) {
  if (!prior.vault || prior.vault !== current.vault || !current.proof) return "denied";
  if (model && !current.models.includes(model)) return "modelChanged";
  if (prior.proof !== current.proof) return "sourcesChanged";
  return "unchanged";
}
