import { ChevronRight, Folder } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "react-aria-components";
import { useMessages } from "../../i18n";
import { MAX_MATERIAL_ITEMS, type MaterialDirectory, type MaterialEntry } from "../../shared/drive-materials";
import { LibraryTaskDialog } from "../score-library/library-task-dialog";
import { captureNavigationIdentity } from "../settings/navigation-events";
import { loadMaterials, materialOwnerHeader, MaterialRequestError, materialsPath, requestMaterial } from "./materials-api";
import { captureMaterialMove } from "./materials-cache";

export default function MoveDialog({ userId, choirId, entries, source, allowed, onClose, onMoved }: {
  userId: string; choirId: string; entries: MaterialEntry[]; source: MaterialDirectory; allowed: boolean;
  onClose(): void; onMoved(target: MaterialDirectory): void;
}) {
  const t = useMessages("library");
  const [target, setTarget] = useState(source);
  const [pendingAction, setPendingAction] = useState<"load" | "move">();
  const busy = !!pendingAction;
  const [error, setError] = useState("");
  const location = useRef<HTMLSpanElement>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const path = target.ancestors;
  const here = path.at(-1)?.id ?? null;
  const selected = new Set(entries.map(entry => entry.id));
  const folders = target.items.filter(item => item.kind === "folder" && !item.isSetlist);
  const full = target.items.length + entries.length > MAX_MATERIAL_ITEMS;
  const scores = entries.flatMap(entry => entry.scoreId ? [entry.scoreId] : []);
  const duplicate = new Set(scores).size !== scores.length || target.items.some(item => item.scoreId && scores.includes(item.scoreId));
  const same = here === entries[0].parentId;

  async function run(write: boolean, id?: string) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const active = captureNavigationIdentity();
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    const signal = controller.signal;
    setPendingAction(write ? "move" : "load");
    setError("");
    try {
      if (!write) {
        const next = await loadMaterials(choirId, id, signal, userId);
        if (next.ancestors.at(-1)?.id !== id || next.ancestors.some(item => item.isSetlist || selected.has(item.id))) {
          throw new MaterialRequestError(409);
        }
        if (active()) {
          setTarget(next);
          requestAnimationFrame(() => location.current?.focus());
        }
        return;
      }
      const save = await captureMaterialMove(userId, choirId, signal);
      if (!active()) return;
      let confirmed = target;
      try {
        const response = await requestMaterial(`/api${materialsPath(choirId)}/move`, {
          method: "POST", signal, headers: { ...materialOwnerHeader(userId), "Content-Type": "application/json" },
          body: JSON.stringify({ parentId: entries[0].parentId, path: path.map(folder => folder.id),
            items: entries.map(({ id, updatedAt }) => ({ id, updatedAt })) }),
        });
        const { ids } = await response.json();
        if (!Array.isArray(ids) || ids.length !== selected.size || !entries.every(item => ids.includes(item.id))) throw new Error();
      } catch (reason) {
        // A lost receipt can hide a committed move. Check the destination
        // before offering a retry, never infer success from source absence.
        if (reason instanceof MaterialRequestError && reason.status < 500 && reason.status !== 409) throw reason;
        const latest = await loadMaterials(choirId, here ?? undefined, signal, userId);
        if (!entries.every(entry => latest.items.some(row => row.id === entry.id && row.updatedAt === entry.updatedAt))) throw reason;
        confirmed = latest;
      }
      window.clearTimeout(timeout);
      await save(entries, confirmed);
      if (active() && !signal.aborted) onMoved(confirmed);
    } catch (reason) {
      const status = reason instanceof MaterialRequestError ? reason.status : 0;
      setError(t(status === 403 ? "apiCurrentlyThereNoOperation" : status === 409 ? "materials.conflict" :
        write ? "pdfVersion2" : "materials.loadFailed"));
    } finally {
      window.clearTimeout(timeout);
      pending.current = null;
      setPendingAction(undefined);
    }
  }

  return <LibraryTaskDialog title={t("materials.move")} size="compact" busy={pendingAction === "move"} onClose={onClose}>
    <div className="material-form material-move">
      {entries.length === 1 && <strong className="material-move-name">{entries[0].name}</strong>}
      <nav className="material-breadcrumbs" aria-label={t("materials.path")}>
        {[{ id: undefined, name: t("materials.title") }, ...path].map((folder, index) =>
          index === path.length ? <span ref={location} tabIndex={-1} key={folder.id ?? "root"} aria-current="page" aria-live="polite">{folder.name}</span> :
            <Button key={folder.id ?? "root"} isDisabled={busy} onPress={() => void run(false, folder.id)}>
              {folder.name}<ChevronRight size={16} aria-hidden="true" />
            </Button>)}
      </nav>
      <div key={here} className="material-score-list">
        {folders.map(item => <Button key={item.id} className="material-move-folder" isDisabled={busy || selected.has(item.id)}
          onPress={() => void run(false, item.id)}>
          <Folder size={20} aria-hidden="true" /><span>{item.name}</span><ChevronRight size={16} aria-hidden="true" />
        </Button>)}
      </div>
      {error && <p role="alert">{error}</p>}
      {!same && duplicate && <p>{t("materials.duplicateScore")}</p>}
      {!same && full && <p>{t("materials.scoreLimit", { count: MAX_MATERIAL_ITEMS - target.items.length })}</p>}
      <div className="material-actions">
        <Button className="primary-button" isDisabled={!allowed || busy || same || full || duplicate} onPress={() => void run(true)}>
          {busy ? t(pendingAction === "move" ? "saving" : "materials.loading") : t("materials.moveHere", { count: entries.length })}
        </Button>
      </div>
    </div>
  </LibraryTaskDialog>;
}
