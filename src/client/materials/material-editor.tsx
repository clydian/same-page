import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "react-aria-components";
import { useMessages } from "../../i18n";
import { MAX_MATERIAL_FILE_BYTES, MAX_MATERIAL_ITEMS, materialCreateSchema, materialNameSchema, materialUpdateSchema, type MaterialEntry } from "../../shared/drive-materials";
import { scoreFileNameKey, type ScoreSummary } from "../../shared/scores";
import { scoreDisplayName } from "../../shared/score-display-name";
import { useNetworkStatus } from "../platform/use-network-status";
import { useUnsavedChangesGuard } from "../settings/use-unsaved-changes";
import { LibraryTaskDialog } from "../score-library/library-task-dialog";

export type MaterialKind = MaterialEntry["kind"];

export type MaterialWrite = { suffix: string; method: string; body?: BodyInit; entryId?: string; references?: { id: string; scoreId: string }[]; removedIds?: string[]; onSaved?(): void };

type Props = {
  kind: MaterialKind;
  setlist?: boolean;
  edit?: MaterialEntry;
  folderId?: string;
  busy: boolean;
  writable: boolean;
  error: string | null;
  reconnect?(): Promise<void>;
  onReload?(): Promise<MaterialEntry | undefined>;
  onClose(): void;
  onSave(write: MaterialWrite): Promise<void>;
};

export function MaterialEditor({ kind, setlist, edit, folderId, busy, writable, error, onSave, onClose, onReload, reconnect }: Props) {
  const online = useNetworkStatus();
  const t = useMessages("library");
  const [id, setId] = useState(() => crypto.randomUUID());
  // A refreshed directory must not rebase the draft behind the user's back.
  const [baseline, setBaseline] = useState(edit);
  const [reloadFailed, setReloadFailed] = useState(false);
  const [draft, setDraft] = useState<{ name: string; text: string; url: string }>();
  const [name, setName] = useState(edit?.name ?? "");
  const [text, setText] = useState(edit?.text ?? "");
  const [url, setUrl] = useState(edit?.url ?? "");
  const [file, setFile] = useState<File>();
  const [invalid, setInvalid] = useState(false);

  const dirty = (kind === "text" || kind === "link") && (Boolean(draft) ||
    name !== (baseline?.name ?? "") || text !== (baseline?.text ?? "") || url !== (baseline?.url ?? ""));
  const { confirm, confirmation } = useUnsavedChangesGuard({ dirty });
  async function close() {
    if (!busy && (!dirty || await confirm() === true)) onClose();
  }

  async function reload() {
    const latest = await onReload?.();
    setReloadFailed(!latest);
    if (!latest) return;
    setDraft({ name, text, url });
    setName(latest.name);
    setText(latest.text ?? "");
    setUrl(latest.url ?? "");
    setBaseline(latest);
    setInvalid(false);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!writable || busy || onReload) return;
    setInvalid(false);
    const values = { id, parentId: folderId ?? null, kind, name, text, url, isSetlist: setlist };
    if (edit) {
      const data = materialUpdateSchema.safeParse({
        name, text: kind === "text" ? text : undefined, url: kind === "link" ? url : undefined, expectedUpdatedAt: baseline?.updatedAt,
      });
      if (!data.success) { setInvalid(true); return; }
      await onSave({ suffix: `/${edit.id}`, method: "PATCH", body: JSON.stringify(data.data), entryId: edit.id });
    } else if (kind === "file") {
      if (!file || file.size < 1 || file.size > MAX_MATERIAL_FILE_BYTES || !materialNameSchema.safeParse(file.name).success) { setInvalid(true); return; }
      const query = new URLSearchParams({ name: file.name, ...(folderId ? { folder: folderId } : {}) });
      await onSave({ suffix: `/file/${id}?${query}`, method: "PUT", body: file, entryId: id });
    } else {
      const data = materialCreateSchema.safeParse(values);
      if (!data.success) { setInvalid(true); return; }
      await onSave({ suffix: "", method: "POST", body: JSON.stringify(data.data), entryId: id });
    }
  }

  function changed() {
    setInvalid(false);
    if (!edit) setId(crypto.randomUUID());
  }

  const invalidFile = kind === "file" && (!file || file.size < 1 || file.size > MAX_MATERIAL_FILE_BYTES);
  const message = reloadFailed ? t("materials.reloadFailed") : invalid ? t(invalidFile ? "materials.fileLimit" : "materials.invalid") : error;
  return <LibraryTaskDialog preserveOnNavigate={dirty} title={t(edit ? kind === "text" || kind === "link" ? "materials.edit" : "rename" : setlist ? "materials.add.setlist" : `materials.add.${kind}`)} busy={busy} onClose={close}>
    <form className="material-form" onSubmit={event => void save(event)}>
      {kind === "file" && !edit ? <label>{t("materials.chooseFile")}<input type="file" required disabled={busy} onChange={event => {
        setFile(event.target.files?.[0]);
        changed();
      }} /><small>{t("materials.fileLimit")}</small></label>
      : <label>{t("attachmentName")}<input value={name} required maxLength={255} disabled={busy} onChange={event => { setName(event.target.value); changed(); }} /></label>}
      {kind === "text" && <label>{t("materials.body")}<textarea value={text} required maxLength={50000} rows={5} disabled={busy} onChange={event => { setText(event.target.value); changed(); }} /></label>}
      {kind === "link" && <label>{t("materials.url")}<input type="url" value={url} required maxLength={2048} disabled={busy} onChange={event => { setUrl(event.target.value); changed(); }} /></label>}
      {draft && <details>
        <summary>{t("materials.unsavedDraft")}</summary>
        <p className="material-text">{draft.name}</p>
        {kind === "text" && <p className="material-text">{draft.text}</p>}
        {kind === "link" && <p className="material-text">{draft.url}</p>}
      </details>}
      {message && <p role="alert">{message}</p>}
      {!busy && !writable && (reconnect
        ? <p role="status">{t("attachmentConnectionHasNotBeen")} {online &&
          <Button type="button" className="text-button" onPress={() => void reconnect().catch(() => {})}>{t("retry")}</Button>}</p>
        : !message && <p role="alert">{t("apiCurrentlyThereNoOperation")}</p>)}
      <div className="material-actions">
        <Button className="secondary-button" onPress={close} isDisabled={busy}>{t("cancel")}</Button>
        {onReload
          ? <Button className="primary-button" type="button" isDisabled={!writable || busy} onPress={() => void reload()}>
            {t(busy ? "materials.loading" : "materials.reloadLatest")}
          </Button>
          : <Button className="primary-button" type="submit" isDisabled={!writable || busy}>
            {t(busy ? "materials.saving" : "save")}
          </Button>}
      </div>
    </form>
    {confirmation}
  </LibraryTaskDialog>;
}

export function MaterialScorePicker({ setlist, scores, items, folderId, busy, writable, error, onSave, onClose }:
  Omit<Props, "kind" | "edit" | "onReload"> & { scores: ScoreSummary[]; items: MaterialEntry[] }) {
  const t = useMessages("library");
  const [search, setSearch] = useState("");
  const [review, setReview] = useState(false);
  const allButton = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // Keep the same request ID across retries, even if the response was lost.
  const [selected, setSelected] = useState(new Map<string, string>());
  const existing = new Map<string, number>();
  const saved = new Map<string, string>();
  for (const item of items) if (item.kind === "score" && item.scoreId) {
    existing.set(item.scoreId, (existing.get(item.scoreId) ?? 0) + 1);
    saved.set(item.id, item.scoreId);
  }
  const confirmed = (scoreId: string, id: string) => setlist ? saved.get(id) === scoreId : existing.has(scoreId);
  const available = new Map(scores.map(score => [score.id, score]));
  const pending = [...selected].filter(([id, ref]) => available.has(id) && !confirmed(id, ref));
  const query = scoreFileNameKey(search.trim());
  const reviewing = review && pending.length > 0;
  const matches = reviewing ? pending.map(([id]) => available.get(id)!) : scores.filter(score => scoreFileNameKey(score.fileName).includes(query))
    .sort((a, b) => a.fileName.localeCompare(b.fileName));

  // A refresh after a lost response can confirm the entire selection.
  const recovered = !!error && selected.size > 0 && [...selected].every(([id, ref]) => confirmed(id, ref));
  useEffect(() => {
    if (recovered && !busy) onClose();
  }, [recovered, busy, onClose]);

  const remaining = MAX_MATERIAL_ITEMS - items.length;
  const overLimit = pending.length > remaining;
  function add() {
    if (!writable || busy || !pending.length || overLimit) return;
    const references = pending.map(([scoreId, id]) => ({ scoreId, id }));
    void onSave({
      suffix: "/scores", method: "POST", references,
      body: JSON.stringify({ parentId: folderId ?? null, references, append: setlist || undefined }),
    });
  }

  return <LibraryTaskDialog size="tall" title={t(setlist ? "materials.addMusic" : "materials.add.score")} busy={busy} onClose={onClose}>
    <div className="material-form material-score-picker">
      <div className="drive-sections" role="group" aria-label={t("materials.selectScore")}>
        <button type="button" ref={allButton} aria-pressed={!reviewing} disabled={busy}
          onClick={() => setReview(false)}>{t("materials.allScores")}</button>
        <button type="button" aria-pressed={reviewing} disabled={busy || !pending.length}
          onClick={() => setReview(true)}>{t("materials.selectedScores", { count: pending.length })}</button>
      </div>
      {!reviewing && <input type="search" aria-label={t("materials.searchScores")} placeholder={t("materials.searchScores")}
        value={search} onChange={event => setSearch(event.target.value)} disabled={busy} />}
      <div key={reviewing ? "review" : "all"} ref={list} className="material-score-list" role="group" aria-label={t("materials.selectScore")}>
        {matches.map((score, index) => {
          const count = existing.get(score.id) ?? 0;
          const added = count > 0 && !setlist;
          const ref = selected.get(score.id);
          const chosen = !!ref && !confirmed(score.id, ref);
          return <label key={score.id}>
            <input type="checkbox" disabled={busy || added || !writable} checked={added || chosen}
              onChange={event => {
                const next = new Map(selected);
                if (event.target.checked) next.set(score.id, crypto.randomUUID());
                else next.delete(score.id);
                if (reviewing) {
                  // Keep keyboard focus in the list when the unchecked row disappears.
                  const boxes = list.current?.querySelectorAll("input");
                  (boxes?.[index + 1] ?? boxes?.[index - 1] ?? allButton.current)?.focus();
                  if (pending.length === 1) setReview(false);
                }
                setSelected(next);
              }} />
            <span>{scoreDisplayName(score.fileName)}{setlist && count > 0 && <small> · {t("materials.inFolder")}{count > 1 && ` ×${count}`}</small>}</span>
            {(reviewing || setlist && chosen) && <small aria-hidden="true">{reviewing ? index + 1 : pending.findIndex(([id]) => id === score.id) + 1}</small>}
            {added && <small>{t("materials.inFolder")}</small>}
          </label>;
        })}
        {!matches.length && <p role="status">{scores.length ? t("scoreSearchNoMatch", { search }) : t("materials.noScores")}</p>}
      </div>
      {overLimit ? <p role="alert">{t("materials.scoreLimit", { count: remaining })}</p>
        : error && pending.length > 0 && <p role="alert">{error}</p>}
      <div className="material-actions">
        <Button className="secondary-button" onPress={onClose} isDisabled={busy}>{t("cancel")}</Button>
        <Button className="primary-button" onPress={add} aria-live="polite" isDisabled={busy || !writable || !pending.length || overLimit}>
          {t(busy ? "materials.addingScores" : "materials.addScores", { count: pending.length })}
        </Button>
      </div>
    </div>
  </LibraryTaskDialog>;
}
