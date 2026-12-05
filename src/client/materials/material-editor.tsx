import { useState, type FormEvent } from "react";
import { Button } from "react-aria-components";
import { useMessages } from "../../i18n";
import { MAX_MATERIAL_FILE_BYTES, materialCreateSchema, materialNameSchema, materialUpdateSchema, type MaterialEntry } from "../../shared/drive-materials";
import type { ScoreSummary } from "../../shared/scores";
import { scoreDisplayName } from "../../shared/score-display-name";
import { LibraryTaskDialog } from "../score-library/library-task-dialog";

export type MaterialKind = MaterialEntry["kind"];

type Props = {
  kind: MaterialKind;
  edit?: MaterialEntry;
  folderId?: string;
  scores: ScoreSummary[];
  busy: boolean;
  writable: boolean;
  error: string | null;
  onClose(): void;
  onSave(suffix: string, method: string, body: BodyInit): Promise<void>;
};

export function MaterialEditor({ kind, edit, folderId, scores, busy, writable, error, onSave, onClose }: Props) {
  const t = useMessages("library");
  const [id, setId] = useState(() => crypto.randomUUID());
  const [name, setName] = useState(edit?.name ?? "");
  const [text, setText] = useState(edit?.text ?? "");
  const [url, setUrl] = useState(edit?.url ?? "");
  const [scoreId, setScoreId] = useState("");
  const [file, setFile] = useState<File>();
  const [invalid, setInvalid] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!writable) return;
    setInvalid(false);
    const values = { id, parentId: folderId ?? null, kind, name, text, url, scoreId };
    if (edit) {
      const data = materialUpdateSchema.safeParse({ name, text: kind === "text" ? text : undefined, url: kind === "link" ? url : undefined });
      if (!data.success) { setInvalid(true); return; }
      await onSave(`/${edit.id}`, "PATCH", JSON.stringify(data.data));
    } else if (kind === "file") {
      if (!file || file.size < 1 || file.size > MAX_MATERIAL_FILE_BYTES || !materialNameSchema.safeParse(file.name).success) { setInvalid(true); return; }
      const query = new URLSearchParams({ name: file.name, ...(folderId ? { folder: folderId } : {}) });
      await onSave(`/file/${id}?${query}`, "PUT", file);
    } else {
      const data = materialCreateSchema.safeParse(values);
      if (!data.success) { setInvalid(true); return; }
      await onSave("", "POST", JSON.stringify(data.data));
    }
  }

  function changed() {
    setInvalid(false);
    if (!edit) setId(crypto.randomUUID());
  }

  const selectScores = [...scores].sort((left, right) => left.fileName.localeCompare(right.fileName));
  return <LibraryTaskDialog title={t(edit ? kind === "text" || kind === "link" ? "materials.edit" : "rename" : `materials.add.${kind}`)} busy={busy} onClose={onClose}>
    <form className="material-form" onSubmit={event => void save(event)}>
      {kind === "file" && !edit ? <label>{t("materials.chooseFile")}<input type="file" required disabled={busy} onChange={event => {
        setFile(event.target.files?.[0]);
        changed();
      }} /><small>{t("materials.fileLimit")}</small></label>
      : kind === "score" ? <label>{t("materials.selectScore")}<select value={scoreId} required disabled={busy} onChange={event => { setScoreId(event.target.value); changed(); }}>
        <option value="">{t("materials.selectScore")}</option>
        {selectScores.map(score => <option key={score.id} value={score.id}>{scoreDisplayName(score.fileName)}</option>)}
      </select></label>
      : <label>{t("attachmentName")}<input value={name} required maxLength={255} disabled={busy} onChange={event => { setName(event.target.value); changed(); }} /></label>}
      {kind === "text" && <label>{t("materials.body")}<textarea value={text} required maxLength={50000} rows={5} disabled={busy} onChange={event => { setText(event.target.value); changed(); }} /></label>}
      {kind === "link" && <label>{t("materials.url")}<input type="url" value={url} required maxLength={2048} disabled={busy} onChange={event => { setUrl(event.target.value); changed(); }} /></label>}
      {kind === "score" && selectScores.length === 0 && <p>{t("materials.noScores")}</p>}
      {(invalid || error) && <p role="alert">{invalid ? t(kind === "file" && (!file || file.size < 1 || file.size > MAX_MATERIAL_FILE_BYTES) ? "materials.fileLimit" : "materials.invalid") : error}</p>}
      <div className="material-actions">
        <Button className="secondary-button" onPress={onClose} isDisabled={busy}>{t("cancel")}</Button>
        <Button className="primary-button" type="submit" isDisabled={!writable || busy || kind === "score" && selectScores.length === 0}>{t(busy ? "materials.saving" : "save")}</Button>
      </div>
    </form>
  </LibraryTaskDialog>;
}
