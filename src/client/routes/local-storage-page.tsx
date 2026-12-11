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

type Selection = { name?: string; items: LocalFileItem[] };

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
  const [busy, setBusy] = useState(false);
  const feedback = useFeedbackMessage();
  const { setMessage } = feedback;
  const items = inventory?.items ?? [];
  const total = items.reduce((sum, item) => sum + item.size, 0);
  const clear = async () => {
    if (!selection || busy) return;
    setBusy(true);
    let bytes = 0;
    const failures: LocalFileItem[] = [];
    for (const item of selection.items) {
      try { bytes += await clearLocalFiles(item.scope); } catch { failures.push(item); }
    }
    setRetrySelection(failures.length ? { items: failures, name: selection.name } : null);
    setMessage(failures.length ? t("localStorageCleanedItemsNotCompleted", { bytes: formatBytes(bytes), length: String(failures.length) })
      : t("localStorageBytesRemoved", { bytes: formatBytes(bytes) }), failures.length ? undefined : { duration: 5000 });
    setBusy(false);
    setSelection(null);
  };

  return <div className="app-page">
    <TaskHeader title={t("localStorageLocalStorage")} backTo={`/choirs/${choirId}`} />
    <main className="page-shell settings-page settings-ux local-storage-page">
      <p className="settings-copy">{t("localStorageDriveOnDevice", { name: inventory?.driveName ?? t("localStorageCurrentCloudDisk") })}</p>
      {inventory === null ? <p role="alert">{t("localStorageUnableReadLocalFile")} <Button className="text-button" onPress={() => refresh(value => value + 1)}>{t("retry")}</Button></p>
        : inventory === undefined ? <p role="status">{t("localStorageCountingLocalFiles")}</p> : <>
          <div className="local-storage-total">
            <div><span>{t("localStorageReclaimable")}</span><strong>{formatBytes(total)}</strong></div>
            {items.length > 0 && <Button className="text-button" onPress={() => setSelection({ items })}>{t("localStorageCleanAll")}</Button>}
          </div>
          {items.length === 0 ? <p className="library-empty-state">{t("localStorageEmpty")}</p> : groups.map(({ kind, label, fallback }) => {
            const rows = items.filter(item => item.kind === kind).map(item => {
              const fileName = item.name ?? item.pdf?.fileName;
              return { item, name: fileName ? (kind === "scores" ? scoreDisplayName(fileName) : fileName) : t(fallback) };
            }).sort((a, b) => b.item.size - a.item.size || a.name.localeCompare(b.name, locale));
            return <section className="local-storage-group" key={kind} aria-label={t(label)}>
              <h2>{t(label)} <span>{formatBytes(rows.reduce((sum, { item }) => sum + item.size, 0))}</span></h2>
              {rows.length > 0 && <ul className="settings-file-list">{rows.map(({ item, name }) =>
                <LocalFileRow key={JSON.stringify(item.scope)} item={item} name={name} onClear={() => setSelection({ name, items: [item] })} />
              )}</ul>}
            </section>;
          })}
        </>}
      <FeedbackMessage feedback={feedback} />
      {retrySelection && <Button className="secondary-button" onPress={() => setSelection(retrySelection)}>{t("localStorageRetryingButNotCompleting")}</Button>}
      <ModalOverlay className="modal-overlay" isOpen={Boolean(selection)} onOpenChange={open => { if (!open && !busy) setSelection(null); }} isDismissable={!busy} isKeyboardDismissDisabled={busy}>
        <Modal className="app-modal"><Dialog className="app-dialog" exitDisabled={busy}>
          <Heading slot="title">{selection?.name ? t("localStorageRemoveOfflineCopy", { name: selection.name }) : t("localStorageCleanAll")}</Heading>
          <p>{t("localStorageRemovalEffect")}</p>
          <div className="settings-actions">
            <Button className="secondary-button" isDisabled={busy} onPress={() => setSelection(null)}>{t("cancel")}</Button>
            <Button className="primary-button" isDisabled={busy} onPress={() => void clear()}>{busy ? t("localStorageCleaningUp") : selection?.name ? t("localStorageRemoveCopy") : t("localStorageConfirmCleanup")}</Button>
          </div>
        </Dialog></Modal>
      </ModalOverlay>
    </main>
  </div>;
}

function LocalFileRow({ item, name, onClear }: { item: LocalFileItem; name: string; onClear(): void }) {
  const t = useMessages("library");
  const { ownerKey, choirId, scoreId } = item.scope;
  const experience = ownerKey.startsWith("experience:");
  const offline = useOfflineScore(item.pdf ? createLocalWorkspace(ownerKey, choirId, scoreId) : null);
  const status = item.kind !== "scores" ? null : !item.pdf ? t("localStorageCachedMusicXml")
    : !offline ? t("localStorageVerifying") : offline.readFailed ? t("localStorageVerificationFailedReopenTry")
    : !offline.record ? t("localStorageCopyNotAvailableNeeds")
    : item.currentVersionId && offline.record.versionId !== item.currentVersionId ? t("localStorageNeedsUpdateOldVersion")
    : t("localStorageAvailableOffline");
  return <li className="settings-file-row">
    <div>
      {item.kind === "scores" ? <FileOpenLink to={`/choirs/${choirId}/scores/${scoreId}${experience ? "?experience=1" : ""}`}>{name}</FileOpenLink> : <strong>{name}</strong>}
      <p>{[formatBytes(item.size), item.pdfCount && item.pdfCount > 1 ? t("localStoragePdfVersions", { count: item.pdfCount }) : null, status, experience ? t("localStorageExperienceCopy") : null].filter(Boolean).join(" · ")}</p>
    </div>
    <Button className="text-button" onPress={onClear} aria-label={t("localStorageRemoveOfflineCopy", { name })}>{t("localStorageRemoveCopy")}</Button>
  </li>;
}
