import { SettingsPreview, type InfoPreview } from "../drives/drive-info-preview";
import { saveSettingsSummary } from "../drives/drive-usage-summary";
import { LoadingStatus } from "../components/loading-status";
import { useEffect, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import { Button, Form, Heading, Input, Label, Modal, ModalOverlay, MenuItem, MenuTrigger, Popover, TextField } from "react-aria-components";
import { useAppLocale, useMessages } from "../../i18n";
import { attachmentListSchema, type ScoreAttachment } from "../../shared/attachments";
import { scoreDisplayName, scorePdfFileName } from "../../shared/score-display-name";
import { replacedPdfListSchema, scoreTrashResponseSchema, type ReplacedPdf, type TrashedScoreSummary } from "../../shared/scores";
import { FeedbackMessage } from "../components/feedback-message";
import { useFeedbackMessage } from "../components/use-feedback-message";
import { diagnosticFetch } from "../diagnostics/diagnostics";
import { PurgeDialog } from "../drives/purge-dialog";
import { Dialog, Menu } from "../navigation/overlays";
import { settingsError } from "../settings/settings-error";
import { isSettingsReadDenied, SettingsRequestError } from "../settings/settings-request";
import { invalidateSettingsLifetime } from "../settings/use-settings-lifetime";
import { attachmentMessage, attachmentPath } from "./attachments/api";
import { attachmentFetch } from "./attachments/request";
import { uploadMessage } from "./library-format";
import { useTrashRestore } from "./use-trash-restore";
import "./file-row-menu.css";

type TrashItem =
  | { kind: "score"; file: TrashedScoreSummary }
  | { kind: "attachment"; file: ScoreAttachment }
  | { kind: "pdf"; file: ReplacedPdf };

const groups = [
  { kind: "score", error: "trashContentsRecycleBinCannotOpened" },
  { kind: "attachment", error: "attachmentTrashDeletedAttachmentCannotRead" },
  { kind: "pdf", error: "replacedPdfTrashReplacedPdfCannotRead" },
] as const;

function itemName(item: TrashItem) {
  return item.kind === "attachment" ? item.file.name : scoreDisplayName(item.file.fileName);
}

async function readTrash(response: Promise<Response>, items: (body: unknown) => TrashItem[]) {
  const result = await response;
  if (!result.ok) throw new SettingsRequestError(result.status);
  return items(await result.json());
}

export function TrashContents({ driveName, preview, userId, choirId, canPurge = false, writable = true, onRestored }: {
  driveName?: string;
  preview?: InfoPreview;
  userId: string;
  choirId: string;
  canPurge?: boolean;
  writable?: boolean;
  onRestored: () => void | Promise<void>;
}) {
  const t = useMessages("library");
  const { locale } = useAppLocale();
  const { lifetime, busy, attempt, reread, runRestore } = useTrashRestore(writable);
  const [items, setItems] = useState<TrashItem[]>([]);
  const [pending, setPending] = useState(true);
  const [previousWritable, setPreviousWritable] = useState(writable);
  const [readErrors, setReadErrors] = useState<Partial<Record<TrashItem["kind"], string>>>({});
  const [purging, setPurging] = useState<TrashItem | null>(null);
  const [editing, setEditing] = useState<Exclude<TrashItem, { kind: "attachment" }> | null>(null);
  const [name, setName] = useState("");
  const [now] = useState(Date.now);
  const feedback = useFeedbackMessage();
  const { setMessage } = feedback;
  const base = `/api/choirs/${choirId}`;

  useEffect(() => {
    if (!writable) return;
    const abort = new AbortController();
    const options = { signal: abort.signal };
    void Promise.allSettled([
      readTrash(diagnosticFetch(base + "/scores/trash", options), body => scoreTrashResponseSchema.parse(body).scores.map(file => ({ kind: "score", file }))),
      readTrash(attachmentFetch(base + "/attachments/trash", options), body => attachmentListSchema.parse(body).attachments.map(file => ({ kind: "attachment", file }))),
      readTrash(diagnosticFetch(base + "/pdf-trash", options), body => replacedPdfListSchema.parse(body).files.map(file => ({ kind: "pdf", file }))),
    ]).then(results => {
      if (abort.signal.aborted) return;
      const errors: typeof readErrors = {};
      const denied = new Set<TrashItem["kind"]>();
      groups.forEach(({ kind, error }, index) => {
        const result = results[index];
        if (result.status === "rejected") {
          errors[kind] = settingsError(result.reason, t(error));
          if (isSettingsReadDenied(result.reason)) denied.add(kind);
        }
      });
      if (denied.size) {
        invalidateSettingsLifetime(lifetime);
        setEditing(null);
        setPurging(null);
      }
      if (driveName && results.every(result => result.status === "fulfilled")) {
        const trashCount = results.reduce((sum, result) => sum + result.value.length, 0);
        void saveSettingsSummary(userId, choirId, driveName, { trashCount }, abort.signal).catch(() => undefined);
      }
      setItems(previous => results.flatMap((result, index) => result.status === "fulfilled" ? result.value
        : previous.filter(item => item.kind === groups[index].kind && !denied.has(item.kind))));
      setReadErrors(errors);
      setPending(false);
    });
    return () => abort.abort();
  }, [base, attempt, writable, lifetime, t, driveName, userId, choirId]);

  if (previousWritable !== writable) {
    setPreviousWritable(writable);
    if (writable) setPending(true);
  }
  if (purging && (!writable || !canPurge)) setPurging(null);
  if (editing && !writable) setEditing(null);

  function path(item: TrashItem) {
    if (item.kind === "attachment") return attachmentPath(choirId, item.file.scoreId, item.file.id);
    return `${base}/${item.kind === "pdf" ? "pdf-trash" : "scores"}/${item.file.id}`;
  }

  function removeRow(item: TrashItem) {
    setItems(current => current.filter(entry => entry.kind !== item.kind || entry.file.id !== item.file.id));
  }

  function restore(item: TrashItem, nextName?: string) {
    let confirmed = false;
    return runRestore(async current => {
      setMessage(null);
      const url = path(item);
      const headers = { "content-type": "application/json" };
      if (item.kind === "score" && nextName) {
        const rename = await diagnosticFetch(url, { method: "PATCH", headers, body: JSON.stringify({ fileName: scorePdfFileName(nextName) }) });
        if (!current()) return;
        if (!rename.ok) {
          const payload = await rename.json().catch(() => null);
          if (current()) setMessage(uploadMessage(rename.status, payload));
          return;
        }
      }
      const send = item.kind === "attachment" ? attachmentFetch : diagnosticFetch;
      const response = await send(url + "/restore", {
        method: "POST",
        ...(item.kind === "pdf" && nextName ? { headers, body: JSON.stringify({ fileName: scorePdfFileName(nextName), expectedReplacedAt: item.file.replacedAt }) } : {}),
      });
      if (!current()) return;
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        if (!current()) return;
        if (item.kind === "score" && response.status === 409 && payload?.error === "filename_conflict") {
          setEditing(item);
          setName(itemName(item));
          setMessage(t("trashContents"));
        } else if (item.kind === "score" && response.status === 404) {
          setEditing(null);
          removeRow(item);
          setMessage(t("trashContentsRefreshCloudDisk"));
        } else if (item.kind === "attachment") setMessage(attachmentMessage(response.status, payload));
        else if (item.kind === "pdf" && response.status === 404) setMessage(t("replacedPdfTrashPdfNoLongerRecoverable"));
        else if (item.kind === "pdf" || response.status === 409) setMessage(uploadMessage(response.status, payload));
        else setMessage(t("trashContentsRestoreNotCompletedTry"));
        return;
      }
      confirmed = true;
      setEditing(null);
      removeRow(item);
      await onRestored();
      if (current()) setMessage(t(item.kind === "score" ? "trashContents2" : item.kind === "pdf" ? "replacedPdfTrashPdfHasBeenRestored" : "trashAttachmentRestored"), { duration: 5000 });
    }, () => setMessage(t(confirmed ? "trashRestoreRefreshFailed" : item.kind === "pdf" ? "replacedPdfTrashRestoringAgainNotCreate"
      : item.kind === "attachment" ? "attachmentTrashRecoveryResultNotConfirmed" : "trashContentsRestoreNotCompletedTry")));
  }

  const errors = [...new Set(Object.values(readErrors))];
  const ordered = [...items].sort((a, b) => (a.file.trashExpiresAt ?? Infinity) - (b.file.trashExpiresAt ?? Infinity));
  const time = new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const pdfLabel = (file: ReplacedPdf) => t("trashPdfVersion", { pages: file.pageCount, time: time.format(file.replacedAt) });
  const target = (item: TrashItem) => item.kind === "pdf" ? itemName(item) + " · " + pdfLabel(item.file) : itemName(item);
  const closeEditor = () => { setEditing(null); setMessage(null); };
  const blocked = (item: TrashItem) => busy || !writable || pending || Boolean(readErrors[item.kind]);
  return <section className="drive-trash" aria-label={t("trashContentsRecycleBinFiles")}>
    {items.length > 0 && <p className="settings-copy">{t("trashRetention")}</p>}
    {!writable ? <p role="status">{t("trashUnavailable")}</p> : pending && !items.length && (preview?.settings?.trashCount != null
      ? <SettingsPreview section="trash" preview={preview} />
      : <LoadingStatus>{t("trashContentsReadingRecycleBin")}</LoadingStatus>)}
    {writable && !pending && errors.length === 0 && items.length === 0 && <p className="library-empty-state">{t("trashEmpty")}</p>}
    {ordered.length > 0 && <ul className="settings-file-list">{ordered.map(item => {
      const days = item.file.trashExpiresAt === null ? null : Math.max(1, Math.ceil((item.file.trashExpiresAt - now) / 86400000));
      const version = item.kind === "pdf" ? pdfLabel(item.file) : null;
      const source = item.kind === "attachment" && item.file.scoreName ? t("trashSourceScore", { name: item.file.scoreName }) : null;
      return <li className="settings-file-row" key={item.kind + item.file.id}>
        <div>
          <strong>{itemName(item)}</strong>
          {version && <p>{version}</p>}
          {source && <p>{source}</p>}
          {days !== null && <p className={days === 1 ? "trash-expiring" : undefined}>{t("trashExpiresAfter", { days })}</p>}
        </div>
        <div className="trash-row-actions">
          <Button className="secondary-button" isDisabled={blocked(item)}
            aria-label={item.kind === "pdf" ? t("replacedPdfTrashRevertIndependentScore") : undefined} aria-description={target(item)}
            onPress={() => {
              if (item.kind !== "pdf") void restore(item);
              else {
                setEditing(item);
                setName(t("replacedPdfTrashRecovery", { name: itemName(item) }));
                setMessage(null);
              }
            }}>{t("membershipManagementRecoveryMembership")}</Button>
          {canPurge && item.kind !== "attachment" && <MenuTrigger>
            <Button className="file-menu-button" aria-label={t("trashMoreActions", { name: target(item) })} isDisabled={blocked(item)}><MoreHorizontal size={20} aria-hidden="true" /></Button>
            <Popover className="file-menu-popover" placement="bottom end">
              <Menu onAction={() => {
                if (feedback.temporary) feedback.dismiss();
                setPurging(item);
              }}><MenuItem className="destructive-link">{t("replacedPdfTrashCompletelyDeleted")}</MenuItem></Menu>
            </Popover>
          </MenuTrigger>}
        </div>
      </li>;
    })}</ul>}
    {editing && <ModalOverlay className="modal-overlay" isOpen isDismissable={!busy} isKeyboardDismissDisabled={busy}
      onOpenChange={open => { if (!open && !busy) closeEditor(); }}>
      <Modal className="app-modal"><Dialog className="app-dialog" exitDisabled={busy}>
        <Heading slot="title">{t(editing.kind === "pdf" ? "replacedPdfTrashRevertIndependentScore" : "trashContentsRenameRestore")}</Heading>
        <strong>{target(editing)}</strong>
        {editing.kind === "pdf" && <p>{t("replacedPdfTrashRevertIndependentScoreWithout")}</p>}
        <Form className="entry-form" onSubmit={event => { event.preventDefault(); if (!blocked(editing)) void restore(editing, name); }}>
          <TextField isRequired value={name} onChange={setName} maxLength={255} isDisabled={blocked(editing)}>
            <Label>{t(editing.kind === "pdf" ? "replacedPdfTrashRestoredFileName" : "trashContentsNewFileNameUse")}</Label><Input />
          </TextField>
          <FeedbackMessage feedback={feedback} className="form-message" />
          <Button className="primary-button" type="submit" isDisabled={blocked(editing) || !name.trim()}>{t(editing.kind === "pdf" ? "trashConfirmIndependentRestore" : "trashContentsRenameRestore")}</Button>
          <Button className="secondary-button" isDisabled={busy} onPress={closeEditor}>{t("cancel")}</Button>
        </Form>
      </Dialog></Modal>
    </ModalOverlay>}
    {errors.length > 0 && <div className="settings-feedback" role="alert">
      {errors.map(error => <p key={error}>{error}</p>)}
      <Button className="text-button" isDisabled={busy || !writable || pending} onPress={() => { setPending(true); reread(); }}>{t("readAgain")}</Button>
    </div>}
    {!editing && <FeedbackMessage feedback={feedback} className="form-message" />}
    {purging && writable && canPurge && <PurgeDialog userId={userId} path={path(purging) + "/purge"}
      title={t(purging.kind === "score" ? "trashContentsCompletelyDeleteScore" : "replacedPdfTrashCompletelyDeletePdf")}
      description={purging.kind === "score" ? t("trashContentsPdfFilesAttachmentsNotes", { name: itemName(purging) }) : target(purging) + " · " + t("replacedPdfTrashRecycleBinPdfNot")}
      onClose={() => setPurging(null)} onComplete={async current => {
        if (!current()) return;
        removeRow(purging);
        setPurging(null);
        await onRestored();
      }} />}
  </section>;
}
