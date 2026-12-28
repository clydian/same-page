import { useEffect, useRef, useState } from "react";
import type { MaterialDirectory, MaterialEntry } from "../../shared/drive-materials";
import { useMessages } from "../../i18n";
import { useExitLayer } from "../navigation/navigation-context";
import { captureNavigationIdentity } from "../settings/navigation-events";
import { holdUpdate } from "../updates/update-safety";
import { applyOrder, sameOrder } from "./material-order";
import { materialsPath, MaterialRequestError, requestMaterial } from "./materials-api";
import { captureOrderReceipt, readMaterialDirectory } from "./materials-cache";

type Draft = { previous: string[]; items: MaterialEntry[]; attempted?: string[] };
const ids = (items: MaterialEntry[]) => items.map(item => item.id);

export function useMaterialOrder({ userId, choirId, folderId, canEdit, active, change, publish, refresh }: {
  userId: string; choirId: string; folderId?: string; canEdit: boolean; active: boolean;
  change(active: boolean): void;
  publish(update: (directory: MaterialDirectory) => MaterialDirectory): void;
  refresh(): void;
}) {
  const t = useMessages("library");
  const [draft, setDraft] = useState<Draft>();
  const [moved, setMoved] = useState<{ name: string; position: number; count: number }>();
  const [selected, setSelected] = useState<number>();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<false | "denied" | "unknown">(false);
  const [conflict, setConflict] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const dirty = draft && (!!draft.attempted || !sameOrder(draft.items, draft.previous));
  useEffect(() => () => operation.current?.abort(), []);
  useEffect(() => {
    if (!active || !dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [active, dirty]);

  function close() {
    setSelected(undefined);
    setDraft(undefined);
    setMoved(undefined);
    setFailed(false);
    setConflict(false);
    change(false);
  }
  function leave() {
    if (operation.current || (dirty && !window.confirm(t("materials.discardOrder")))) return "cancelled";
    if (draft?.attempted || conflict) refresh();
    close();
    return true;
  }
  useExitLayer(active, "editing", leave);

  async function finish() {
    if (!draft || operation.current || conflict) return;
    if (!dirty) return close();
    if (!canEdit) return setFailed("unknown");
    const controller = operation.current = new AbortController();
    const { signal } = controller;
    const current = captureNavigationIdentity();
    const release = holdUpdate();
    setSaving(true);
    setFailed(false);
    const order = ids(draft.items);
    let previous = draft.previous;
    async function latest() {
      const fresh = await readMaterialDirectory(userId, choirId, folderId, true,
        AbortSignal.any([signal, AbortSignal.timeout(15000)]), { requireFresh: true });
      if (!fresh || !current() || signal.aborted) throw new Error("order_unverified");
      publish(() => fresh);
      return fresh.items;
    }
    try {
      // Retry only against the original baseline or our own confirmed prior write.
      if (draft.attempted) {
        const items = await latest();
        if (sameOrder(items, order)) return close();
        if (sameOrder(items, draft.attempted)) previous = draft.attempted;
        else if (!sameOrder(items, previous)) return setConflict(true);
      }
      const receipt = captureOrderReceipt(userId, choirId, folderId, signal).catch(() => null);
      setDraft({ ...draft, previous, attempted: order });
      try {
        const response = await requestMaterial("/api" + materialsPath(choirId) + "/order", {
          method: "PUT", signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
          headers: { "X-Same-Page-Owner-User-Id": userId, "Content-Type": "application/json" },
          body: JSON.stringify({ parentId: folderId ?? null, previous, order }),
        });
        if (response.status !== 204) throw new Error("order_unverified");
      } catch (error) {
        if (signal.aborted || !current() || (error instanceof MaterialRequestError && error.status < 500)) throw error;
        // A timeout can follow a successful commit. A cached listing cannot prove it.
        const items = await latest();
        if (sameOrder(items, order)) return close();
        if (!sameOrder(items, previous)) return setConflict(true);
        return setFailed("unknown");
      }
      if (!current() || signal.aborted) throw new Error("order_unverified");
      publish(directory => applyOrder(directory, previous, order));
      void receipt.then(save => save?.(previous, order)).catch(() => {});
      close();
      refresh();
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof MaterialRequestError && error.code === "material_conflict") setConflict(true);
      else setFailed(error instanceof MaterialRequestError && error.status === 403 && error.confirmedDenial ? "denied" : "unknown");
      if (error instanceof MaterialRequestError && [401, 403, 404, 409].includes(error.status)) refresh();
    } finally {
      release();
      operation.current = null;
      if (!signal.aborted) setSaving(false);
    }
  }

  function move(from: number, to: number, name: string) {
    setSelected(undefined);
    if (!draft || saving || conflict || from === to || to < 0 || to >= draft.items.length) return;
    const items = [...draft.items];
    items.splice(to, 0, ...items.splice(from, 1));
    setMoved({ name, position: to + 1, count: items.length });
    setDraft({ ...draft, items });
  }
  return {
    start(items: MaterialEntry[]) {
      setDraft({ items, previous: ids(items) });
      change(true);
    },
    select(index: number, name: string) {
      if (selected === undefined) setSelected(index);
      else move(selected, index, name);
    },
    items: active ? draft?.items : undefined, selected, moved, move, finish, leave, saving, failed, conflict,
  };
}
