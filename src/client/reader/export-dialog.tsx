import { useMessages } from "../../i18n";
import { Button } from "react-aria-components";
import { GUEST_NOTE_LAYER_ID } from "../annotations/guest-notes";
import { LibraryTaskDialog, LibraryTaskLoading } from "../score-library/library-task-dialog";
import { LoadingStatus } from "../components/loading-status";
import { type ExportTarget } from "./export-session";
import { groupReaderLayers } from "./reader-layer-groups";
import { useExportSession } from "./use-export-session";
import "./export-dialog.css";

type Props = ExportTarget & { originalOnly?: boolean; onClose(): void };

export function ExportDialog(props: Props) {
  const { workspace, score, authenticatedUserId } = props;
  const key = JSON.stringify([workspace.scopeKey, workspace.sessionEpoch, workspace.syncLockToken, score.currentVersion.id, score.fileName, authenticatedUserId, props.originalOnly]);
  return <ExportDialogContent key={key} {...props} />;
}

function ExportDialogContent(props: Props) {
  const t = useMessages("reader");
  const library = useMessages("library");
  const current = useExportSession(props);
  const { score: { fileName }, onClose } = props;
  if (!current) return <LibraryTaskLoading title={t("sharePdf")} size="tall" onClose={onClose} />;
  const { session, snapshot: { prepared, layers, selected, includeNotes, file, message, readError, sharing, shareFailed } } = current;
  const canShare = file ? canSharePdf(file) : false;
  const needsRetry = !file && Boolean(readError || message);
  const primaryLabel = needsRetry ? t(readError ? "retryRead" : "retry")
    : !file ? t("preparing") : sharing ? t("sharing") : t(canShare ? "sharePdf" : "downloadPdf");
  const { shared, personal, memberShares } = groupReaderLayers(layers);
  const layerGroups = [
    { id: "shared", title: t("sharedLayer"), layers: shared },
    { id: "personal", title: t("myPersonalLayers"), layers: personal },
    { id: "member-shares", title: t("memberShares"), layers: memberShares },
  ];
  return <LibraryTaskDialog title={t("sharePdf")} size="tall" onClose={onClose}><div className="export-dialog">
    <p className="export-file-name">{fileName}</p>
    {!prepared && !message && <LoadingStatus>{t("preparingPdfAndNotes")}</LoadingStatus>}
    {prepared && <>
      <fieldset className="export-mode" disabled={sharing}><legend>{t("shareContents")}</legend>
        <label><input type="radio" name="export-content" checked={!includeNotes} onChange={() => { session.setIncludeNotes(false); }} />{t("originalScoreOnly")}</label>
        <label><input type="radio" name="export-content" disabled={props.originalOnly} checked={includeNotes} onChange={() => { session.setIncludeNotes(true); }} />{t("containsNotes")}</label>
      </fieldset>
      {includeNotes && <div className="export-layers">
        <p className="export-help">{t("selectedNotesVisibleToRecipients")}</p>
        {layerGroups.map(group => group.layers.length > 0 && <fieldset key={group.id} disabled={sharing}>
          <legend>{group.title}</legend>
          {group.layers.map(layer => <label className="export-layer" key={layer.id}>
            <input type="checkbox" checked={selected.includes(layer.id)} onChange={event => { session.setLayerSelected(layer.id, event.target.checked); }} />
            <span className="export-layer-color" style={{ background: layer.displayColor }} />
            <span>{layer.id === GUEST_NOTE_LAYER_ID ? t("previewNotes") : layer.name}</span>
          </label>)}
        </fieldset>)}
        {layers.length === 0 && <p>{t("noShareableLayers")}</p>}
        <p className="export-help">{selected.length ? t("exportSelectionCount", { count: selected.length }) : t("exportOriginalWhenEmpty")}</p>
      </div>}
    </>}
    {includeNotes && selected.some(id => !layers.some(layer => layer.id === id)) && <p role="alert">{t("unavailableExportLayers")}<Button isDisabled={sharing} onPress={session.removeUnavailableLayers}>{t("removeUnavailableLayers")}</Button></p>}
    {readError && <p role="alert">{readError}</p>}
    {message && <p role="alert">{message}</p>}
    {file && !sharing && <p className="export-help" role="status">{canShare ? t("preparedPdfShare") : t("preparedPdfDownload")}</p>}
    <div className="export-actions">
      <Button className="secondary-button" onPress={onClose}>{sharing ? library("stopWaiting") : t("cancel")}</Button>
      {file && canShare && shareFailed && <Button className="secondary-button" isDisabled={sharing} onPress={() => downloadPdf(file)}>{t("downloadPdf")}</Button>}
      <Button className="primary-button" isDisabled={sharing || (!file && !needsRetry)} onPress={() => {
        if (needsRetry) session.retry();
        else if (file && canShare) void session.share();
        else if (file) downloadPdf(file);
      }}>{primaryLabel}</Button>
    </div>
  </div></LibraryTaskDialog>;
}

function canSharePdf(file: File) {
  try { return typeof navigator.share === "function" && navigator.canShare?.({ files: [file] }) === true; }
  catch { return false; }
}

function downloadPdf(file: File) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url; link.download = file.name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
