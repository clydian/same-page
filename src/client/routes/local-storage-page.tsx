import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Button, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useParams } from "react-router-dom";
import { useAppLocale, useMessages } from "../../i18n";
import { scoreDisplayName } from "../../shared/score-display-name";
import { useApplicationIdentity } from "../auth/application-identity";
import { FeedbackMessage } from "../components/feedback-message";
import { TaskHeader } from "../components/task-header";
import { useFeedbackMessage } from "../components/use-feedback-message";
import { Dialog } from "../navigation/overlays";
import { clearLocalFiles, localFileInventory, type LocalFileItem } from "../offline/local-files";
import { useOfflineScore } from "../offline/use-offline-score";
import { createLocalWorkspace } from "../platform/local-workspace";
import { FileOpenLink } from "../score-library/file-open-link";
import { formatBytes } from "../score-library/library-format";

const groups = [
  { kind: "scores", label: "localStorageScores", fallback: "localStorageUnnamedScore" },
  { kind: "practice", label: "localStoragePractice", fallback: "localStorageUnnamedPractice" },
  { kind: "materials", label: "localStorageMaterials", fallback: "localStorageUnnamedMaterial" },
] as const;

type Row = { id: string; item: LocalFileItem; name: string };
type Selection = Row[];

function sizeOf(rows: Row[]) {
  return formatBytes(rows.reduce((sum, row) => sum + row.item.size, 0));
}

export default function LocalStoragePage() {
  const { choirId = "" } = useParams();
  const { localUserId, restoring } = useApplicationIdentity();
  return <LocalStorage key={JSON.stringify([localUserId, choirId])} choirId={choirId} userId={localUserId} ready={!restoring} />;
}

function LocalStorage({ choirId, userId, ready }: { choirId: string; userId: string | null; ready: boolean }) {
  const { locale } = useAppLocale();
  const t = useMessages("library");
  const [revision, refresh] = useState(0);
  const inventory = useLiveQuery(() => ready ? localFileInventory(choirId, userId).catch(() => null) : undefined, [ready, choirId, userId, revision]);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [retrySelection, setRetrySelection] = useState<Selection | null>(null);
  const [filter, setFilter] = useState<"all" | LocalFileItem["kind"]>("all");
  const [checked, setChecked] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const feedback = useFeedbackMessage();
  const { setMessage } = feedback;
  const items = inventory?.items ?? [];
  const available = groups.filter(group => items.some(item => item.kind === group.kind));
  const type = available.some(group => group.kind === filter) ? filter : "all";
  const kindsByName = new Map<string, LocalFileItem["kind"] | "mixed">();
  const rows = items.filter(item => type === "all" || item.kind === type).map(item => {
    const fileName = item.name ?? item.pdf?.fileName;
    const fallback = groups.find(group => group.kind === item.kind)!.fallback;
    const name = fileName ? (item.kind === "scores" ? scoreDisplayName(fileName) : fileName) : t(fallback);
    const kind = kindsByName.get(name);
    kindsByName.set(name, kind && kind !== item.kind ? "mixed" : item.kind);
    return { item, name, id: JSON.stringify(item.scope) };
  }).sort((a, b) => b.item.size - a.item.size || a.name.localeCompare(b.name, locale));
  for (const row of rows) {
    if (kindsByName.get(row.name) === "mixed") row.name += " · " + t(groups.find(group => group.kind === row.item.kind)!.label);
  }
  const picked = rows.filter(row => checked?.includes(row.id));
  const allChecked = picked.length === rows.length;
  const single = selection?.length === 1 ? selection[0] : null;
  const clear = async () => {
    if (!selection || busy) return;
    setBusy(true);
    let bytes = 0;
    const failures: Selection = [];
    for (const row of selection) {
      try { bytes += await clearLocalFiles(row.item.scope); } catch { failures.push(row); }
    }
    setRetrySelection(failures.length ? failures : null);
    setChecked(null);
    setFilter("all");
    setMessage(failures.length ? t("localStorageCleanedItemsNotCompleted", { bytes: formatBytes(bytes), length: String(failures.length) })
      : t("localStorageBytesRemoved", { bytes: formatBytes(bytes) }), failures.length ? undefined : { duration: 5000 });
    setBusy(false);
    setSelection(null);
  };

  return <div className="app-page storage-page-shell">
    <TaskHeader title={t("localStorageLocalStorage")} subtitle={inventory?.driveName} backTo={`/choirs/${choirId}`} />
    <main className="page-shell settings-page settings-ux local-storage-page">
      {inventory === null ? <p role="alert">{t("localStorageUnableReadLocalFile")} <Button className="text-button" onPress={() => refresh(value => value + 1)}>{t("retry")}</Button></p>
        : inventory === undefined ? <p role="status">{t("localStorageCountingLocalFiles")}</p> : <>
          <div className="local-storage-total">
            <div><span>{t("localStorageReclaimable")}</span><strong>{sizeOf(rows)}</strong></div>
            {rows.length > 0 && <Button className="secondary-button" onPress={() => {
              if (checked) setChecked(null);
              else if (rows.length === 1) setSelection(rows);
              else setChecked([]);
            }}>{t(checked ? "cancel" : rows.length === 1 ? "localStorageRemoveCopy" : "localStorageSelect")}</Button>}
          </div>
          {rows.length === 0 ? <p className="library-empty-state">{t("localStorageEmpty")}</p> : <>
            {checked ? <label className="storage-select-all"><input type="checkbox" checked={allChecked}
              onChange={() => setChecked(allChecked ? [] : rows.map(row => row.id))} />{t("localStorageSelectAll")}</label>
              : available.length > 1 && <select className="storage-filter" aria-label={t("localStorageTypes")} value={type}
                onChange={event => setFilter(event.target.value as typeof filter)}>
                <option value="all">{t("localStorageTypes")}</option>
                {available.map(group => <option key={group.kind} value={group.kind}>{t(group.label)}</option>)}
              </select>}
            <ul className="settings-file-list storage-files">{rows.map(row =>
              <LocalFileRow key={row.id} item={row.item} name={row.name} checked={checked?.includes(row.id)}
                toggle={() => setChecked(current => current?.includes(row.id) ? current.filter(id => id !== row.id) : [...(current ?? []), row.id])} />
            )}</ul>
            {checked && <div className="storage-actions">
              <strong role="status">{t("localStorageSelectedSize", { count: picked.length, bytes: sizeOf(picked) })}</strong>
              <Button className="primary-button" isDisabled={!picked.length} onPress={() => setSelection(picked)}>{t("localStorageRemoveCopy")}</Button>
            </div>}
          </>}
        </>}
      <FeedbackMessage feedback={feedback} />
      {retrySelection && <Button className="secondary-button" onPress={() => setSelection(retrySelection)}>{t("localStorageRetryingButNotCompleting")}</Button>}
      <ModalOverlay className="modal-overlay" isOpen={Boolean(selection)} onOpenChange={open => { if (!open && !busy) setSelection(null); }} isDismissable={!busy} isKeyboardDismissDisabled={busy}>
        <Modal className="app-modal"><Dialog className="app-dialog" exitDisabled={busy}>
          <Heading slot="title">{single ? t("localStorageRemoveOfflineCopy", { name: single.name }) : t("localStorageRemoveCopy")}</Heading>
          {selection && <strong>{single ? formatBytes(single.item.size) : t("localStorageSelectedSize", { count: selection.length, bytes: sizeOf(selection) })}
            {single?.item.pdfCount && single.item.pdfCount > 1 ? " · " + t("localStoragePdfVersions", { count: single.item.pdfCount }) : null}
            {single?.item.hasMusicXml && " · " + t("localStorageCachedMusicXml")}</strong>}
          {selection && !single && <ul className="storage-confirm-files">{selection.map(row => <li key={row.id}>{row.name}</li>)}</ul>}
          <p>{t("localStorageRemovalEffect")}</p>
          <div className="settings-actions">
            <Button className="secondary-button" isDisabled={busy} onPress={() => setSelection(null)}>{t("cancel")}</Button>
            <Button className="primary-button" isDisabled={busy} onPress={() => void clear()}>{busy ? t("localStorageCleaningUp") : t("localStorageConfirmCleanup")}</Button>
          </div>
        </Dialog></Modal>
      </ModalOverlay>
    </main>
  </div>;
}

type LocalFileRowProps = { item: LocalFileItem; name: string; checked?: boolean; toggle(): void };

function LocalFileRow(props: LocalFileRowProps) {
  const [attempt, setAttempt] = useState(0);
  return <LocalFileEntry key={attempt} {...props} retried={attempt > 0} retry={() => setAttempt(value => value + 1)} />;
}

function LocalFileEntry({ item, name, checked, toggle, retried, retry }: LocalFileRowProps & { retried: boolean; retry(): void }) {
  const reader = useMessages("reader");
  const t = useMessages("library");
  const { ownerKey, choirId, scoreId } = item.scope;
  const experience = ownerKey.startsWith("experience:");
  const offline = useOfflineScore(item.pdf ? createLocalWorkspace(ownerKey, choirId, scoreId) : null);
  const status = item.kind !== "scores" ? null : !item.pdf ? t("localStorageCachedMusicXml")
    : !offline ? t("localStorageVerifying") : offline.readFailed ? reader("retryOfflineRead")
    : !offline.record ? t("localStorageCopyNotAvailableNeeds")
    : item.currentVersionId && offline.record.versionId !== item.currentVersionId ? t("localStorageNeedsUpdateOldVersion")
    : retried ? t("localStorageAvailableOffline") : null;
  const selecting = checked !== undefined;
  const Wrapper = selecting ? "label" : "div";
  const details = [
    item.pdfCount && item.pdfCount > 1 ? t("localStoragePdfVersions", { count: item.pdfCount }) : null,
    status, experience ? t("localStorageExperienceCopy") : null].filter(Boolean).join(" · ");
  return <li><Wrapper className="storage-row">
    {selecting && <input type="checkbox" aria-label={name} checked={checked} onChange={toggle} />}
    <span>
      {!selecting && item.kind === "scores" ? <FileOpenLink to={`/choirs/${choirId}/scores/${scoreId}${experience ? "?experience=1" : ""}`}>{name}</FileOpenLink> : <strong>{name}</strong>}
      {details && <small role={retried ? "status" : undefined}>{details}</small>}
      {!selecting && item.pdf && offline?.readFailed && <Button className="secondary-button" aria-description={name} onPress={retry}>
        {t("offlineScoreControlRetryVerification")}
      </Button>}
    </span>
    <span className="storage-size">{formatBytes(item.size)}</span>
  </Wrapper></li>;
}
