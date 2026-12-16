import { useMessages } from "../../../i18n";
import { useEffect, useRef, useState } from "react";
import { attachmentSchema, type ScoreAttachment } from "../../../shared/attachments";
import { attachmentFetch as diagnosticFetch } from "./request";
import { useSettingsMutation } from "../../settings/settings-mutation";
import { SettingsRequestError } from "../../settings/settings-request";
import { uploadBody, type UploadProgress } from "../upload-transport";
import { attachmentMessage, attachmentPath, readAttachmentRecovery, readMarkdown } from "./api";

export type AttachmentWrite =
  | { kind: "upload"; name: string; file: File }
  | { kind: "link"; name: string; url: string }
  | { kind: "modify"; name: string; url?: string; revision: number }
  | { kind: "trash"; revision: number }
  | { kind: "markdown"; name: string; text: string; revision: number | null };
export type AttachmentReceipt = { attachment: ScoreAttachment | null; text?: string };

export type AttachmentChanged = (update?: { attachment: ScoreAttachment; created: boolean }) => Promise<void>;
function creatingAttachment(intent: AttachmentWrite) {
  return intent.kind === "upload" || intent.kind === "link" || (intent.kind === "markdown" && intent.revision === null);
}

// A mounted attachment owns one stable request identity. The view supplies
// content intent; confirmation, recovery and refresh ordering stay here.
export function useAttachmentMutation({ choirId, scoreId, id, enabled, original, onChanged, onSaved, onComplete }: {
  choirId: string; scoreId: string; id: string; enabled: boolean;
  original?: ScoreAttachment;
  onChanged: AttachmentChanged;
  onSaved?: (receipt: AttachmentReceipt) => void;
  onComplete?: () => void;
}) {
  const t = useMessages("library");
  const attempt = useRef<{ intent: AttachmentWrite; receipt?: AttachmentReceipt } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const [saved, setSaved] = useState(false);
  const [detail, setDetail] = useState<string | null>(null);
  const [progress, setProgress] = useState<UploadProgress>();
  useEffect(() => () => abort.current?.abort(), []);
  const accept = (receipt: AttachmentReceipt) => {
    if (receipt.attachment && (receipt.attachment.id !== id || receipt.attachment.scoreId !== scoreId || receipt.attachment.trashExpiresAt !== null)) {
      throw new Error("invalid_attachment_receipt");
    }
    if (attempt.current) attempt.current.receipt = receipt;
    setSaved(true);
    onSaved?.(receipt);
  };
  async function recover(isCurrent: () => boolean) {
    const pending = attempt.current;
    if (!pending) return false;
    if (!pending.receipt) {
      const intent = pending.intent;
      const creating = creatingAttachment(intent);
      const signal = AbortSignal.timeout(9000);
      const recovery = await readAttachmentRecovery(choirId, scoreId, id, creating ? "create" : intent.kind === "trash" ? "trash" : "modify", signal);
      if (!isCurrent()) return false;
      setDetail(null);
      if (recovery.state === "pending") {
        setDetail(t("useAttachmentMutationAttachmentStillBeingSaved"));
        throw new SettingsRequestError(409);
      }
      if (creating && recovery.state === "absent") {
        setProgress(undefined);
        setDetail(t("useAttachmentMutationAttachmentHasNotBeen"));
      } else if (intent.kind === "trash" && (recovery.state === "trashed" || recovery.state === "absent")) {
        accept({ attachment: null });
      } else if (recovery.state === "available") {
        const row = recovery.attachment;
        if (intent.kind === "markdown") {
          const remote = await readMarkdown(choirId, scoreId, id, signal);
          if (!isCurrent()) return false;
          if (remote.text === intent.text && remote.attachment.name === intent.name) accept(remote);
          else if (remote.attachment.revision === intent.revision) setDetail(t("useAttachmentMutationDocumentHasNotBeen"));
          else conflict();
        } else if (intent.kind !== "trash" && row.name === intent.name
          && (intent.kind !== "link" && intent.kind !== "modify" || intent.url === undefined || row.url === intent.url)
          && (intent.kind !== "upload" || row.sizeBytes === intent.file.size)) accept({ attachment: row });
        else if (!creating && "revision" in intent && row.revision === intent.revision) setDetail(t("useAttachmentMutationModificationHasNotBeen"));
        else conflict();
      } else throw new SettingsRequestError(404);
    }
    return Boolean(pending.receipt);
  }
  const mutation = useSettingsMutation({ enabled, refresh: async isCurrent => {
    if (!attempt.current) return;
    const saved = await recover(isCurrent);
    if (!isCurrent()) return;
    const { intent, receipt } = attempt.current;
    await onChanged(receipt?.attachment ? { attachment: receipt.attachment, created: creatingAttachment(intent) } : undefined);
    if (isCurrent() && saved) onComplete?.();
  } });
  function conflict(): never {
    setDetail(t("useAttachmentMutationAttachmentHasChangedCurrent"));
    throw new SettingsRequestError(409);
  }
  const save = (intent: AttachmentWrite) => mutation.submit(async wait => {
    // SettingsMutation admits the submission synchronously before this runs;
    // a double click cannot replace the intent being recovered.
    attempt.current = { intent };
    setSaved(false); setDetail(null); setProgress(undefined);
    abort.current = new AbortController();
    const signal = AbortSignal.any([wait, abort.current.signal]);
    const path = attachmentPath(choirId, scoreId, id);
    if (intent.kind === "upload" || intent.kind === "markdown") {
      const body = intent.kind === "upload" ? intent.file : new Blob([intent.text], { type: "text/markdown; charset=utf-8" });
      const revision = intent.kind === "markdown" ? intent.revision : null;
      const query = new URLSearchParams({ name: intent.name, size: String(body.size), ...(revision === null ? {} : { expectedRevision: String(revision) }) });
      return uploadBody(`${path}/file?${query}`, body, signal, value => { if (!signal.aborted) setProgress(value); }, revision === null ? "POST" : "PUT");
    }
    if (intent.kind === "trash") return diagnosticFetch(`${path}?expectedRevision=${intent.revision}`, { method: "DELETE", signal });
    const body = intent.kind === "link" ? { id, name: intent.name, url: intent.url } : { name: intent.name, ...(intent.url === undefined ? {} : { url: intent.url }), expectedRevision: intent.revision };
    return diagnosticFetch(intent.kind === "link" ? `/api/choirs/${encodeURIComponent(choirId)}/scores/${encodeURIComponent(scoreId)}/attachments/links` : path, {
      method: intent.kind === "link" ? "POST" : "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal,
    });
  }, {
    rejectionMessage: attachmentMessage,
    recoverUnconfirmed: recover,
    confirmed: async (response, isCurrent) => {
      // PATCH confirms the expected revision and increments it once. It
      // returns 204, so retain the existing timestamp until the list arrives.
      const attachment = response.status !== 204 ? attachmentSchema.parse((await response.json()).attachment)
        : intent.kind === "modify" && original?.revision === intent.revision
          ? { ...original, name: intent.name, url: intent.url ?? original.url, revision: intent.revision + 1 }
          : null;
      if (!attachment && intent.kind !== "trash") throw new Error("missing_attachment_receipt");
      if (isCurrent()) accept({ attachment, ...(intent.kind === "markdown" ? { text: intent.text } : {}) });
    },
  });
  return { stopWaiting: mutation.stopWaiting, pending: mutation.pending, blocked: mutation.blocked, needsRefresh: mutation.needsRefresh, refresh: mutation.refresh, message: detail ?? mutation.message, saved, progress, save, cancel: () => abort.current?.abort() };
}
