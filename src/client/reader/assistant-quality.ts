import type { QualityRecord } from "../../shared/assistant-quality";
import { component, omitAnswer, safeText } from "../../shared/assistant-quality";
import { attachmentFormat } from "../../shared/attachments";
import type { Answer } from "../../shared/score-assistant";
import { buildId } from "../../shared/build";
import type { Turn } from "./assistant-chats";

// Legacy blocks can render fragments. Catalog hosts expose the resolved node
// even for custom React views. Component ids are scoped to one surface and stay local.
type Host = Element & { node?: { type: string; componentId: string } };
const selectors = {
  Heading: ".sa-prose, p",
  Text: ".sa-prose, p",
  Keyboard: ".piano-keyboard",
  Movement: ".sa-lines",
  Voice: ".sa-excerpt",
  Practice: ".sa-tool:not([aria-expanded])",
  Pitch: ".sa-tool[aria-expanded]",
  Tabs: "ul",
};

function describeComponents(answer: Answer, stack?: Element | null) {
  const result: QualityRecord["components"] = [];
  function add(name: string, node?: Element) {
    const type = component.safeParse(name);
    if (!type.success) return;
    const state = !node ? "unknown" : node.childElementCount || node.textContent ? "mounted" : "empty";
    result.push({ type: type.data, state });
  }
  const children: Host[] = Array.from(stack?.children ?? []);
  for (const { type } of answer.blocks) {
    const i = children.findIndex((el) => el.matches(selectors[type]));
    add(type, i < 0 ? undefined : children.splice(i, 1)[0]);
  }
  const roots = children.filter((el) => el.node?.componentId === "root");
  answer.surfaces?.forEach(({ components }, i) => {
    const root = roots[i];
    const nodes = new Map<string, Host>();
    if (root) {
      for (const el of [root, ...root.querySelectorAll<Host>("*")]) {
        if (el.node) nodes.set(el.node.componentId, el);
      }
    }
    for (const { id, component } of components) {
      const el = nodes.get(id);
      add(component, el?.node?.type === component ? el : undefined);
    }
  });
  return result;
}

// Names stay local. Match literal names and stems, never treat a filename as a pattern.
export function prepareQuality(record: QualityRecord, names: string[], text: string) {
  record.omitted = omitAnswer(record);
  const labels = new Set(
    names
      .flatMap((name) => {
        const label = name.normalize().trim();
        const dot = label.lastIndexOf(".");
        return dot > 0 && (attachmentFormat(label) || /\.markdown$/i.test(label))
          ? [label, label.slice(0, dot)]
          : [label];
      })
      .filter(Boolean)
      .sort((a, b) => b.length - a.length),
  );
  function mask(value: string) {
    let masked = safeText(value).normalize();
    for (const label of labels) masked = masked.replaceAll(label, "…");
    return masked;
  }
  record.question = mask(record.question);
  if (!record.omitted && text) record.answer = mask(text).slice(0, 12000);
}

export function startQuality(
  chat: string,
  turn: Turn,
  model: QualityRecord["model"],
  history: number,
  retry: boolean,
  omitted: boolean,
) {
  const start = performance.now();
  const record: QualityRecord = {
    chat,
    turn: turn.id!,
    attempt: crypto.randomUUID(),
    retry,
    build: buildId,
    page: turn.page,
    model,
    history,
    image: !!turn.attached,
    materials: 0,
    notation: false,
    question: turn.question,
    omitted: omitted || !!turn.attached,
    durationMs: 0,
    outcome: "incomplete",
    requests: [],
    components: [],
  };
  return { record, elapsed: () => Math.round(performance.now() - start) };
}

export async function saveQuality(
  user: string,
  record: QualityRecord,
  container: HTMLElement | null,
  answer?: Answer,
) {
  try {
    // Let React commit the final answer. Hidden or unmounted controls remain unknown.
    if (answer) {
      await new Promise((resolve) => setTimeout(resolve, 120));
      const stack = container?.querySelector(`[data-turn="${record.turn}"] .sa-stack`);
      record.components = describeComponents(answer, stack);
    }
    await fetch("/api/assistant-quality", {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user, record }),
    });
  } catch {
    // Best effort only. Never queue private text or retry a turn.
  }
}
