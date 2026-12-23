import { useLayoutEffect, useRef, useCallback } from "react";
import type { Chat, Turn, openChats } from "./assistant-chats";

type Snapshot = Omit<Chat, "model" | "proof"> & {
  proof?: string;
  model?: Chat["model"];
  pending: boolean;
  result?: Turn;
  partial: string;
};

export function useAssistantSnapshot(
  store: Awaited<ReturnType<typeof openChats>> | undefined,
  {
    id,
    proof,
    model,
    notationId,
    draft: question,
    turns,
    clip,
    temporary,
    pending,
    result,
    partial,
  }: Snapshot,
  warn: (value: boolean) => void,
) {
  const snapshot = useRef<Chat | null>(null);
  useLayoutEffect(() => {
    if (!proof || !model) {
      snapshot.current = null;
      return;
    }
    const saved =
      pending && result
        ? turns.map((t) => (t === result ? { ...t, partial, failed: "incomplete" as const } : t))
        : turns;
    snapshot.current = {
      id,
      proof,
      model,
      notationId,
      turns: saved,
      draft: question,
      clip,
      temporary,
    };
    if (!pending && store) void store.save(snapshot.current).catch(() => warn(true));
  }, [id, proof, model, notationId, question, turns, clip, pending, result, partial, store, temporary, warn]);
  useLayoutEffect(
    () => () => {
      if (store && snapshot.current) void store.save(snapshot.current).catch(() => {});
    },
    [store],
  );
  const clearSnapshot = useCallback(() => {
    snapshot.current = null;
  }, []);
  return { readSnapshot: () => snapshot.current, clearSnapshot };
}
