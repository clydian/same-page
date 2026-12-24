import type { QualityRecord } from "../../shared/assistant-quality";
import { probe, type AssistantModel } from "../../shared/score-assistant";
import { request, type Source } from "./assistant-request";

export type Access = typeof probe._output & { page: number };

export async function inspect(target: Source, signal: AbortSignal, quality?: QualityRecord) {
  const current = probe.parse(await request(target, signal, {}, undefined, quality));
  return { ...current, page: target.page };
}

// Terra remains visible for local history and the picker. Only probe.models permits sending.
export function visibleModels({ models }: Access): AssistantModel[] {
  return models.includes("gpt-6.1-terra") ? models : [...models, "gpt-6.1-terra"];
}

// A changed vault means a different membership, score version or key.
// Only a successful probe in the same vault may carry a draft forward.
export function accessChange(prior: Access, current: Access, model?: AssistantModel) {
  if (!prior.vault || prior.vault !== current.vault || !current.proof) return "denied";
  if (model && !visibleModels(current).includes(model)) return "modelChanged";
  if (prior.proof !== current.proof) return "sourcesChanged";
  if (model && !current.models.includes(model)) return "paused";
  return "unchanged";
}
