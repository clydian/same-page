import { useAppLocale, useMessages } from "../../../i18n";
import { AttachmentModule } from "./attachment-module";
import { AttachmentConnectionFeedback, AttachmentShell } from "./attachment-shell";
import MarkdownAttachment from "./markdown-attachment";
import AudioPreview from "./audio-preview";
import { LoadingStatus } from "../../components/loading-status";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { connections, connectionUrl } from "../../connection/connection";
import { Button, Form, Input, Label, TextField } from "react-aria-components";
import { Pencil, Upload } from "lucide-react";
import { attachmentAccept, attachmentFormat, attachmentNameSchema, attachmentUrlSchema, type ScoreAttachment } from "../../../shared/attachments";
import { scoreDisplayName } from "../../../shared/score-display-name";
import { UploadProgressView } from "../upload-progress-view";
import type { AttachmentSelection } from "./attachment-list";
import { attachmentFileUrl, attachmentMessage } from "./api";
import { type AttachmentChanged, useAttachmentMutation } from "./use-attachment-mutation";
import { attachmentActionTitle } from "./attachment-presentation";
import { validateMusicXmlFile } from "../../playback/validate-musicxml";

const loadPdf = () => import("./pdf-preview");


export type FileKind = "audio" | "pdf" | "markdown" | "musicxml";
export type AttachmentDialogProps = { selection: AttachmentSelection; choirId: string; ownerKey: string; canModify: boolean; writable: boolean; onClose: () => void; onChanged: AttachmentChanged; uploadKind?: FileKind; onBack?: () => void; onCompose?: () => void };
type Props = AttachmentDialogProps;
export default function AttachmentDialog(props: Props) {
  const t = useMessages("library");
  const { selection, choirId, onClose } = props;
  const { attachment, score, action } = selection;
  if (action === "markdown" || (action === "open" && attachment?.kind === "markdown")) return <MarkdownAttachment {...props} />;
  if (action !== "open" || !attachment) return <AttachmentForm {...props} />;
  return <AttachmentShell title={attachment.name} subtitle={scoreDisplayName(score.fileName)} wide={attachment.kind === "pdf"} onClose={onClose}>
    {attachment.kind === "audio" ? <AttachmentAudioPreview attachment={attachment} choirId={choirId} />
      : <AttachmentModule load={loadPdf} props={{ url: attachmentFileUrl(choirId, attachment) }} fallback={<LoadingStatus className="attachment-pdf">{t("attachmentOpeningPdf")}</LoadingStatus>} />}
  </AttachmentShell>;
}

function AttachmentAudioPreview({ attachment, choirId }: { attachment: ScoreAttachment; choirId: string }) {
  useSyncExternalStore(connections.subscribe, connections.getSnapshot);
  return <AudioPreview url={connectionUrl(attachmentFileUrl(choirId, attachment))} sizeBytes={attachment.sizeBytes} label={attachment.name} />;
}

function AttachmentForm({ selection: { score, action, attachment }, choirId, writable, onClose, onChanged, uploadKind = "audio", onBack, onCompose }: Props & {
  uploadKind?: FileKind; onBack?: () => void; onCompose?: () => void;
}) {
  const t = useMessages("library");
  const { locale } = useAppLocale();
  const [name, setName] = useState(attachment?.name ?? "");
  const [url, setUrl] = useState(attachment?.url ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [validation, setValidation] = useState<string | null>(null);
  const [requestId] = useState(() => attachment?.id ?? crypto.randomUUID());
  const validationAbort = useRef<AbortController | null>(null);
  useEffect(() => () => validationAbort.current?.abort(), []);
  const mutation = useAttachmentMutation({ choirId, scoreId: score.id, id: requestId, original: attachment, enabled: writable, onChanged, onComplete: onClose });
  const { progress } = mutation;
  const isLink = action === "link" || attachment?.kind === "link";
  const dirty = action === "upload" ? Boolean(file) : action === "trash" ? false : name !== (attachment?.name ?? "") || url !== (attachment?.url ?? "");
  const save = async () => {
    const validUrl = attachmentUrlSchema.safeParse(url);
    const effectiveName = name.trim() || (isLink && validUrl.success ? new URL(validUrl.data).hostname : "");
    if (action !== "trash" && (!attachmentNameSchema.safeParse(effectiveName).success || (isLink && !validUrl.success))) { setValidation(t("attachmentEnterNameValidHttp")); return false; }
    if (action === "upload" && !file) { setValidation(t("attachmentSelectFileFirst")); return false; }
    setValidation(null); setName(effectiveName);
    const saved = await mutation.save(action === "upload" && file ? { kind: "upload", name: effectiveName, file }
      : action === "trash" ? { kind: "trash", revision: attachment!.revision }
      : action === "link" ? { kind: "link", name: effectiveName, url }
      : { kind: "modify", name: effectiveName, ...(isLink ? { url } : {}), revision: attachment!.revision });
    return saved === true;
  };
  const uploadLabel = { audio: t("audio"), musicxml: t("attachmentPlayableSheetMusic"), pdf: "PDF", markdown: t("attachmentDocumentationMd") }[uploadKind];
  const title = attachmentActionTitle(action, attachment, uploadKind, locale);
  return <AttachmentShell title={title} subtitle={scoreDisplayName(score.fileName)} dirty={dirty && !mutation.saved} busy={mutation.pending} stopWaiting={action === "upload" ? undefined : mutation.stopWaiting} blocked={mutation.blocked} save={save} onClose={onClose} onBack={onBack} message={validation ?? mutation.message}>
    {(dirty || mutation.pending || mutation.needsRefresh) && <AttachmentConnectionFeedback writable={writable} />}
    <Form className="entry-form attachment-form" onSubmit={event => { event.preventDefault(); void save(); }}>
      {action === "upload" && <>
        {uploadKind === "markdown" && !file && <><Button className="attachment-compose" onPress={onCompose}><Pencil size={18} />{t("attachmentWriteDirectly")}</Button><p className="attachment-or">{t("attachmentUploadExistingDocuments")}</p></>}
        <label className="attachment-file-picker"><Upload size={22} strokeWidth={1.5} /><span>{file?.name ?? { audio: t("attachmentSelectAudioFile"), musicxml: t("attachmentSelectMusicxmlFile"), pdf: t("attachmentSelectPdfFile"), markdown: t("attachmentSelectMdFile") }[uploadKind]}</span>
          <input className="visually-hidden" aria-label={t("attachmentSelectAttachmentFile")} type="file" accept={attachmentAccept(uploadKind)} disabled={mutation.blocked} onChange={async event => {
        validationAbort.current?.abort();
        const chosen = event.target.files?.[0]; if (!chosen) return;
        const format = attachmentFormat(chosen.name);
        if (!format || format.kind !== uploadKind) { setFile(null); setValidation(t("attachmentSelectFileWhichSupports", { uploadLabel: String(uploadLabel), value2: String(attachmentAccept(uploadKind).split(",").join("、")) })); return; }
        if (chosen.size > format.maxBytes) { setFile(null); setValidation(attachmentMessage(413, null)); return; }
        if (format.kind === "musicxml") {
          const controller = new AbortController(); validationAbort.current = controller;
          setFile(null); setValidation(t("attachmentCheckingSheetMusic"));
          try {
            await validateMusicXmlFile(chosen, controller.signal, locale);
          } catch (error) {
            if (!controller.signal.aborted) setValidation(error instanceof Error ? error.message : t("attachmentUnableReadSheetMusic"));
            return;
          }
          if (controller.signal.aborted) return;
        }
        setFile(chosen); setName(chosen.name); setValidation(null);
      }} /></label><p className="attachment-help">{t("attachmentUploadLimits", { formats: attachmentAccept(uploadKind).split(",").join(" · "), size: { audio: 50, musicxml: 20, pdf: 20, markdown: 1 }[uploadKind] })}</p></>}
      {action === "trash" ? <p>{t("confirmTrashAttachment", { name: attachment?.name ?? "" })}</p> : (action !== "upload" || file) && <>
        <TextField isRequired={!isLink} value={name} onChange={setName} maxLength={255} isDisabled={mutation.blocked}><Label>{isLink ? t("attachmentNameOptional") : t("attachmentName")}</Label><Input autoFocus={action !== "upload"} /></TextField>
        {isLink && <TextField isRequired value={url} onChange={setUrl} isDisabled={mutation.blocked}><Label>{t("attachmentUrl")}</Label><Input type="url" placeholder={t("urlPlaceholder")} /></TextField>}
      </>}
      {mutation.pending && action === "upload" && <><UploadProgressView name={name} progress={progress} /><p role="status">{progress?.processing ? t("attachmentSavingAttachment") : t("attachmentUploading")}</p></>}
      {(action !== "upload" || file || mutation.needsRefresh) && <div className="attachment-form-actions"><Button className="primary-button" type="submit" isDisabled={mutation.blocked || (action === "upload" && !file)}>{mutation.pending ? t("saving") : action === "trash" ? t("moveToTrash") : action === "upload" ? t("attachmentUpload") : action === "link" ? t("attachmentAdd") : t("save")}</Button>
        {mutation.pending && action !== "upload" && <Button className="secondary-button" onPress={mutation.stopWaiting}>{t("stopWaiting")}</Button>}
        {mutation.pending && action === "upload" && <Button className="secondary-button" onPress={mutation.cancel}>{t("attachmentCancelUpload")}</Button>}
        {mutation.needsRefresh && <Button className="secondary-button" isDisabled={!writable} onPress={() => void mutation.refresh().catch(() => {})}>{t(mutation.saved ? "markdownAttachmentRefreshAttachmentList" : "attachmentCheckSavedResults")}</Button>}
      </div>}
    </Form>
  </AttachmentShell>;
}
