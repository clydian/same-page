import { useEffect, useRef, useState } from "react";
import { liveQuery } from "dexie";
import { Button } from "react-aria-components";
import { ChevronDown } from "lucide-react";
import { useMessages } from "../../i18n";
import type { MaterialEntry } from "../../shared/drive-materials";
import { scoreDisplayName, scorePdfFileName } from "../../shared/score-display-name";
import type { ScoreSummary } from "../../shared/scores";
import { LoadingStatus } from "../components/loading-status";
import AttachmentPdfPreview from "../score-library/attachments/pdf-preview";
import "../score-library/attachments/attachments.css";
import "../reader/export-dialog.css";
import { LibraryTaskDialog } from "../score-library/library-task-dialog";
import { ExportError } from "../reader/export-error";
import { holdUpdate } from "../updates/update-safety";
import { FolderPdfError, folderLayer, mergeFolderPdfs, readFolderLayers, type FolderLayer, type ScoreLayers } from "./folder-export";

type Props = {
  setlist?: boolean; choirId: string; online: boolean; name: string; entries: MaterialEntry[];
  scores: Map<string, ScoreSummary>; userId: string; onClose(): void;
};

export default function FolderExportDialog({ setlist, choirId, online, name, entries, scores, userId, onClose }: Props) {
  const t = useMessages("library");
  const reader = useMessages("reader");
  // Capture the folder order and exact source versions for this export.
  const [sources] = useState(() => entries.map(entry => {
    const score = entry.scoreId ? scores.get(entry.scoreId) : undefined;
    return { entry, score, name: entry.kind === "score" ? scoreDisplayName(score?.fileName ?? entry.name) : entry.name };
  }));
  const [includeNotes, setIncludeNotes] = useState(false);
  const [layers, setLayers] = useState<Map<string, ScoreLayers>>();
  const [layerError, setLayerError] = useState<string>();
  const [readAttempt, setReadAttempt] = useState(0);
  const [global, setGlobal] = useState<string[]>([]);
  const [overrides, setOverrides] = useState<Record<string, string[]>>({});
  const [progress, setProgress] = useState<number>();
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<{ url: string; file: File; shareable: boolean }>();
  const [preview, setPreview] = useState(false);
  const observation = useRef<{ unsubscribe(): void } | null>(null);
  const output = useRef<string | null>(null);
  const exporting = useRef<AbortController | null>(null);
  const busy = progress !== undefined;
  const unavailable = sources.find(({ entry, score }) => entry.kind === "score" && !score);
  const hasScores = sources.some(source => source.score);
  const sharedChoice = new Map<string, FolderLayer>();
  for (const { layers: scoreLayers } of layers?.values() ?? []) {
    for (const layer of scoreLayers) {
      const choice = folderLayer(layer);
      if (choice) sharedChoice.set(choice.key, choice);
    }
  }

  useEffect(() => {
    if (!includeNotes || layers) return;
    const controller = new AbortController();
    void readFolderLayers(choirId, userId, sources, online, controller.signal).then(result => {
      if (!controller.signal.aborted) setLayers(result);
    }).catch(failure => {
      if (controller.signal.aborted) return;
      setLayerError(failure instanceof FolderPdfError ? t("materials.exportFileFailed", { name: failure.fileName }) : t("materials.layersFailed"));
    });
    return () => controller.abort();
  }, [choirId, userId, sources, includeNotes, layers, readAttempt, online, t]);
  useEffect(() => () => {
    observation.current?.unsubscribe();
    exporting.current?.abort();
    if (output.current) URL.revokeObjectURL(output.current);
  }, []);

  function resetResult() {
    observation.current?.unsubscribe();
    if (output.current) URL.revokeObjectURL(output.current);
    output.current = null;
    setResult(undefined);
    setPreview(false);
    setError(undefined);
  }

  function layerIds(entryId: string, choices: ScoreLayers) {
    return overrides[entryId] ?? choices.layers.filter(layer => global.includes(folderLayer(layer)?.key ?? "")).map(layer => layer.id);
  }

  async function generate() {
    if (exporting.current) return;
    resetResult();
    const controller = exporting.current = new AbortController();
    const release = holdUpdate();
    setProgress(0);
    try {
      const selections = new Map(sources.flatMap(({ entry, score }) => {
        const data = includeNotes && score ? layers?.get(score.id) : undefined;
        return data ? [[entry.id, { ...data, layerIds: layerIds(entry.id, data) }] as const] : [];
      }));
      const { blob, check } = await mergeFolderPdfs({ choirId, online, sources, selections, userId, signal: controller.signal, onProgress: setProgress });
      controller.signal.throwIfAborted();
      const file = new File([blob], scorePdfFileName(name), { type: blob.type });
      output.current = URL.createObjectURL(file);
      let shareable = false;
      try { shareable = typeof navigator.share === "function" && navigator.canShare?.({ files: [file] }) === true; }
      catch { /* Download is always available. */ }
      setResult({ url: output.current, file, shareable });
      observation.current = liveQuery(check).subscribe({
        error: () => {
          resetResult();
          setError(reader("exportPermissionsChanged"));
        },
      });
    } catch (failure) {
      if (controller.signal.aborted) return;
      controller.abort(); // Stop any outstanding read-ahead.
      if (failure instanceof FolderPdfError) {
        setError(t(failure.missing ? "materials.exportFileMissing" : "materials.exportFileFailed", { name: failure.fileName }));
      } else setError(failure instanceof ExportError ? reader(failure.messageId) : t("materials.exportFailed"));
    } finally {
      exporting.current = null;
      release();
      setProgress(undefined);
    }
  }

  async function share(file: File) {
    setError(undefined);
    try { await navigator.share({ files: [file] }); }
    catch (failure) {
      if (output.current === result?.url && !(failure instanceof Error && failure.name === "AbortError")) {
        setError(reader("exportShareFailed"));
      }
    }
  }

  const download = result && <a href={result.url} download={result.file.name} className="primary-link">{reader("downloadPdf")}</a>;
  return <LibraryTaskDialog title={t("materials.export")} size="tall" onClose={onClose} busy={busy}>
    <div className="export-dialog folder-export">
      <div className="folder-export-settings">
        <div className="folder-export-contents">
          <strong>{name}</strong>
          {setlist && <p>{t("materials.exportAll", { count: sources.length })}</p>}
          <ol aria-label={t("materials.order")}>{sources.map(({ entry, name }) => <li key={entry.id}>{name}</li>)}</ol>
        </div>
        {hasScores && <fieldset className="export-mode" disabled={busy}><legend>{reader("shareContents")}</legend>
          <label><input type="radio" name="folder-notes" checked={!includeNotes} onChange={() => { resetResult(); setIncludeNotes(false); }} />{reader("originalScoreOnly")}</label>
          <label><input type="radio" name="folder-notes" checked={includeNotes} onChange={() => { resetResult(); setLayerError(undefined); setIncludeNotes(true); }} />{reader("containsNotes")}</label>
        </fieldset>}
        {includeNotes && !layers && (layerError ? <div role="alert">{layerError} <Button onPress={() => { setLayerError(undefined); setReadAttempt(value => value + 1); }}>{t("retry")}</Button></div>
          : <LoadingStatus>{reader("preparingPdfAndNotes")}</LoadingStatus>)}
        {includeNotes && layers && <div className="export-layers">
          {(["shared", "personal"] as const).map(group => {
            const choices = [...sharedChoice.values()].filter(choice => choice.group === group);
            return choices.length > 0 && <fieldset key={group} disabled={busy}><legend>{reader(group === "shared" ? "sharedLayer" : "myPersonalLayers")}</legend>
              <div className="folder-export-layer-choices">
                {choices.map(choice => <label className="export-layer" key={choice.key}><input type="checkbox" checked={global.includes(choice.key)} onChange={event => {
                  resetResult();
                  setGlobal(event.target.checked ? [...global, choice.key] : global.filter(key => key !== choice.key));
                }} /><span>{choice.name}</span></label>)}
              </div>
            </fieldset>;
          })}
          {sharedChoice.size === 0 && <p>{reader("noShareableLayers")}</p>}
          {sharedChoice.size > 0 && <details className="folder-export-per-score">
            <summary>{t("materials.perScore")}<ChevronDown size={16} aria-hidden="true" /></summary>
            {sources.map(({ entry, score, name }) => {
              const options = score && layers.get(score.id);
              if (!options?.layers.length) return null;
              const selected = layerIds(entry.id, options);
              const customized = overrides[entry.id] !== undefined;
              return <fieldset key={entry.id} disabled={busy}><legend>{name}</legend>
                <label className="export-layer"><input type="checkbox" checked={customized} onChange={event => {
                  resetResult();
                  setOverrides(previous => {
                    const next = { ...previous };
                    if (event.target.checked) next[entry.id] = selected;
                    else delete next[entry.id];
                    return next;
                  });
                }} />{t("materials.customLayers")}</label>
                {customized && options.layers.map(layer => <label className="export-layer" key={layer.id}>
                  <input type="checkbox" checked={selected.includes(layer.id)} onChange={event => {
                    resetResult();
                    setOverrides({ ...overrides, [entry.id]: event.target.checked ? [...selected, layer.id] : selected.filter(id => id !== layer.id) });
                  }} />{layer.name}</label>)}
              </fieldset>;
            })}
          </details>}
        </div>}
        {unavailable && <p role="alert">{t("materials.exportFileFailed", { name: unavailable.name })}</p>}
        {error && <p role="alert">{error}</p>}
      </div>
      <div className="material-actions folder-export-actions">
        {busy ? <>
          <div className="folder-export-progress" role="status">
            {progress === sources.length ? <LoadingStatus>{t("libraryExportPreparing")}</LoadingStatus> : <>
              {t("materials.progress", { done: progress, count: sources.length })}
              <progress aria-hidden="true" max={sources.length} value={progress} />
            </>}
          </div>
          <Button className="secondary-button" onPress={() => exporting.current?.abort()}>{t("cancel")}</Button>
        </>
          : result ? <>
            <Button className="secondary-button" onPress={() => setPreview(true)}>{t("materials.openPdf")}</Button>
            {result.shareable && <Button className="secondary-button" onPress={() => void share(result.file)}>{reader("share")}</Button>}
            {download}
          </> : <Button className="primary-button" isDisabled={Boolean(unavailable) || includeNotes && !layers}
            onPress={() => void generate()}>{t("materials.generate")}</Button>}
      </div>
      {result && preview && <LibraryTaskDialog title={result.file.name} size="tall" onClose={() => setPreview(false)}>
        <div className="export-dialog folder-export">
          <AttachmentPdfPreview url={result.url} />
          <div className="material-actions folder-export-actions">
            <Button className="secondary-button" onPress={() => setPreview(false)}>{t("materials.closePreview")}</Button>
            {download}
          </div>
        </div>
      </LibraryTaskDialog>}
    </div>
  </LibraryTaskDialog>;
}
