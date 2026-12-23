import { useEffect, useRef, useState } from "react";
import type { QualityRecord } from "../../shared/assistant-quality";
import { safeText } from "../../shared/assistant-quality";
import { buildId } from "../../shared/build";
import type { Turn } from "./assistant-chats";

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
    question: safeText(turn.question),
    omitted: omitted || !!turn.attached,
    durationMs: 0,
    outcome: "incomplete",
    requests: [],
    components: [],
  };
  return { record, elapsed: () => Math.round(performance.now() - start) };
}

async function exchange(user: string, command?: object) {
  const response = await fetch("/api/assistant-quality", {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    ...(command && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user, command }),
    }),
  });
  if (response.status === 204) return;
  if (!response.ok) throw Error();
  const state = (await response.json()) as { user?: string; generation: string | null; saved?: boolean };
  if (!command && state.user !== user) throw Error();
  return state;
}

export function useQuality(user?: string | null) {
  const [state, set] = useState<{ user: string; generation: string | null }>();
  const [message, notify] = useState<"missing" | "deleted" | "unavailable" | "saved">();
  const revision = useRef(0);
  const [busy, wait] = useState(false);
  useEffect(() => {
    if (!user) return;
    let active = true;
    void exchange(user)
      .then((data) => {
        if (active && data) set({ user, generation: data.generation });
      })
      .catch(() => {
        if (active) notify("unavailable");
      });
    return () => {
      active = false;
    };
  }, [user]);
  async function change(action: "enable" | "disable" | "delete") {
    if (!user) return;
    revision.current++;
    wait(true);
    try {
      const next = await exchange(user, { action });
      if (!next) throw Error();
      set({ user, generation: next.generation });
      notify(action === "delete" ? "deleted" : undefined);
    } catch {
      notify("unavailable");
    } finally {
      wait(false);
    }
  }
  const generation = state?.user === user ? state?.generation : undefined;
  async function save(record: QualityRecord, container: HTMLElement | null) {
    if (!user || !generation) return;
    const check = ++revision.current;
    try {
      // Re-check consent before transmitting text, even from a tab left open on another device.
      const current = await exchange(user);
      if (current?.generation !== generation) {
        if (check !== revision.current) return;
        set({ user, generation: current?.generation ?? null });
        notify("missing");
        return;
      }
      const section = container?.querySelector('[data-turn="' + record.turn + '"]');
      const blocks = section?.querySelectorAll(".sa-stack > div");
      record.components.forEach((component, i) => {
        const node = blocks?.[i];
        if (node) component.state = node.childElementCount || node.textContent ? "mounted" : "empty";
      });
      if (!(await exchange(user, { action: "record", generation, record }))?.saved) throw Error();
      if (check === revision.current) notify("saved");
    } catch {
      if (check === revision.current) notify("missing");
    }
  }
  return { generation, busy, message, change, save };
}
