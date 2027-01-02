import { createPlayerSession, type PlayerSession } from "@same-page/player";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { useMessages } from "../../i18n";
import type practiceMessages from "../../i18n/messages/zh-Hans/practice.json";
import { transcriptionJobSchema, transcriptionPageLimit, transcriptionPdfLimit, type TranscriptionJob } from "../../shared/transcription";
import { readBody } from "../../shared/read-transport";
import { diagnosticFetch, diagnosticRead, diagnosticWrite } from "../diagnostics/diagnostics";
import { useApplicationIdentity } from "../auth/application-identity";
import { TaskHeader } from "../components/task-header";
import { MusicXmlPractice } from "../playback/musicxml-practice";
import "./transcription.css";

type Score = { id: string; name: string; versionId: string; pages: number };
type Credits = { personal: number; drive: number; allowed: boolean };
type ScoreList = { state: "loading" | "failed"; scores?: undefined } | { state: "ready"; scores: Score[] };
type ErrorMessage = "inputError" | "requestError" | "unavailable" | "resultError" | "failedQuote";

function useTranscriptionMessages() {
  const t = useMessages("practice");
  return (key: keyof typeof practiceMessages.transcription) => t(`transcription.${key}` as const);
}

export default function TranscriptionPage() {
  const { choirId } = useParams();
  const { authenticatedUserId, authenticatedSessionId, onlineState } = useApplicationIdentity();
  const t = useTranscriptionMessages();
  return <div className="app-page transcription-page">
    <TaskHeader title={t("title")} backTo={`/choirs/${choirId}/tools`} />
    <main className="page-shell transcription-main">
      {choirId && authenticatedUserId ? <TranscriptionForm key={`${choirId}:${authenticatedSessionId}`} choirId={choirId} userId={authenticatedUserId} />
        : <p role="status">{t(onlineState === "checking" ? "loading" : "unavailable")}</p>}
    </main>
  </div>;
}

function TranscriptionForm({ choirId, userId }: { choirId: string; userId: string }) {
  const t = useTranscriptionMessages();
  const base = `/api/choirs/${encodeURIComponent(choirId)}/transcription`;
  const field = useId();
  const [scores, setScores] = useState<ScoreList>({ state: "loading" });
  const [source, setSource] = useState("library");
  const [scoreId, setScoreId] = useState("");
  const [file, setFile] = useState<File>();
  const messages = useMessages("practice");
  const [credits, setCredits] = useState<Credits>();
  const [local, setLocal] = useState(false);
  const [payer, setPayer] = useState<"personal" | "drive">("personal");
  const [uploadPages, setUploadPages] = useState<number>();
  const requestId = useRef<string | null>(null);
  const [job, setJob] = useState<TranscriptionJob>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorMessage>();
  const [failedPollJobId, setFailedPollJobId] = useState<string>();
  const [preview, setPreview] = useState(false);
  const lifetime = useRef<AbortController | null>(null);
  const jobId = job?.id;
  const state = job?.state;
  const jobUrl = `${base}/${jobId}`;
  const active = state === "running";
  const ready = state === "ready";
  const visibleError = error ?? ((active || ready) && failedPollJobId === jobId ? "requestError" : undefined);
  const score = scores.scores?.find(item => item.id === scoreId);

  const pages = source === "library" ? score?.pages : uploadPages;
  const insufficient = credits && credits[payer] < (pages ?? 1);
  useEffect(() => {
    requestId.current = null;
  }, [file, payer, source, scoreId]);

  useEffect(() => {
    if (source !== "upload" || !file) return;
    let cancelled = false;
    let task: import("../reader/pdf-document").PdfDocumentLoad | undefined;
    async function inspect(selected: File) {
      if (!selected.size || selected.size > transcriptionPdfLimit) throw new Error("invalid_pdf");
      const [{ loadPdfDocument }, bytes] = await Promise.all([import("../reader/pdf-document"), selected.arrayBuffer()]);
      if (cancelled) return;
      task = loadPdfDocument(bytes);
      const { document } = await task.promise;
      if (document.numPages > transcriptionPageLimit) throw new Error("invalid_pdf");
      if (!cancelled) setUploadPages(document.numPages);
    }
    void inspect(file).catch(() => { if (!cancelled) setError("inputError"); }).finally(() => task?.destroy());
    return () => { cancelled = true; task?.destroy(); };
  }, [source, file]);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void diagnosticFetch(base, { signal: controller.signal, cache: "no-store" }).then(async response => {
      if (!response.ok) throw new Error("unavailable");
      const data: { scores: Score[]; credits: Credits; local: boolean; job: TranscriptionJob | null } = await response.json();
      if (controller.signal.aborted) return;
      setCredits(data.credits);
      setLocal(data.local);
      if (data.job) setJob(transcriptionJobSchema.parse(data.job));
      if (!controller.signal.aborted) setScores({ state: "ready", scores: data.scores });
    }).catch(() => { if (!controller.signal.aborted) setScores({ state: "failed" }); });
    return () => controller.abort();
  }, [base]);

  useEffect(() => {
    if (!jobId || (!active && !ready)) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      try {
        // Polling advances the job. Verify the entry first, then send one GET per tick.
        const response = await diagnosticWrite(jobUrl, { method: "GET", signal: controller.signal, cache: "no-store" });
        if ([401, 403, 404].includes(response.status)) {
          if (!controller.signal.aborted) setJob(current => current?.id === jobId ? { id: jobId, state: "revoked" } : current);
          return;
        }
        if (!response.ok) throw new Error("status_failed");
        const data = await response.json();
        const next = transcriptionJobSchema.parse(data);
        if (controller.signal.aborted) return;
        setFailedPollJobId(undefined);
        if (data.credits) setCredits(data.credits);
        setJob(current => current?.id === jobId && current.state !== "cancelled" ? next : current);
      } catch {
        if (!controller.signal.aborted) setFailedPollJobId(jobId);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void check(), ready ? 5000 : local ? 600 : 3000);
      }
    };
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [jobId, jobUrl, active, ready, local]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const signal = lifetime.current?.signal;
    if (!signal || busy || active || !pages || insufficient || !credits || (payer === "drive" && !credits.allowed) || (source === "library" ? !score : !file)) return;
    if (source === "upload" && file && (file.size === 0 || file.size > transcriptionPdfLimit)) {
      setError("inputError");
      return;
    }
    setBusy(true);
    setError(undefined);
    setJob(undefined);
    setPreview(false);
    try {
      requestId.current ??= crypto.randomUUID();
      const query = new URLSearchParams({ payer, pages: String(pages), requestId: requestId.current });
      const response = await diagnosticWrite(base + "?" + query, {
        method: "POST", signal,
        headers: { "Content-Type": source === "library" ? "application/json" : "application/pdf", "X-Same-Page-Owner-User-Id": userId },
        body: source === "library" ? JSON.stringify({ scoreId: score?.id, versionId: score?.versionId }) : file,
      });
      if (signal.aborted) return;
      if (response.ok) {
        setJob(transcriptionJobSchema.parse(await response.json()));
        requestId.current = null;
      } else {
        setError([402, 403, 409].includes(response.status) ? "failedQuote" : [400, 413, 415].includes(response.status) ? "inputError" : "requestError");
        if (response.status === 503) requestId.current = null;
      }
    } catch {
      if (!signal.aborted) setError("requestError");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function cancel() {
    const signal = lifetime.current?.signal;
    if (!signal || !job) return;
    setBusy(true);
    try {
      const response = await diagnosticWrite(jobUrl, { method: "DELETE", signal });
      if (!response.ok) throw new Error("cancel_failed");
      const data = await response.json();
      if (!signal.aborted) { setCredits(data.credits); setJob({ id: job.id, state: "cancelled" }); }
    } catch {
      if (!signal.aborted) setError("requestError");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function download() {
    const signal = lifetime.current?.signal;
    if (!signal) return;
    try {
      const { bytes, type } = await readResult(`${jobUrl}/musicxml`, signal);
      const blob = new Blob([bytes], { type });
      if (signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "transcription.musicxml";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      if (!signal.aborted) setError("resultError");
    }
  }

  if (scores.state !== "ready" || !credits) return <p role="status">{t(scores.state === "loading" ? "loading" : "unavailable")}</p>;
  return <>
    {local && <p className="transcription-local-note">{t("localFixture")}</p>}
    <form onSubmit={event => void submit(event)} className="transcription-form">
      <fieldset disabled={busy || active}>
        <legend className="visually-hidden">{t("title")}</legend>
        <div className="transcription-field"><label htmlFor={`${field}-source`}>{t("source")}</label>
        <select id={`${field}-source`} value={source} onChange={event => { setSource(event.target.value); setFile(undefined); setUploadPages(undefined); setError(undefined); }}>
          <option value="library">{t("library")}</option>
          <option value="upload">{t("upload")}</option>
        </select></div>
        <div className="transcription-field"><label htmlFor={`${field}-pdf`}>{t("pdf")}</label>
        {source === "library" ? <select id={`${field}-pdf`} value={scoreId} required onChange={event => setScoreId(event.target.value)}>
          <option value="">{t(scores.scores.length ? "choosePdf" : "noPdf")}</option>
          {scores.scores.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select> : <input id={`${field}-pdf`} type="file" accept=".pdf,application/pdf" required
          onChange={event => { setUploadPages(undefined); setFile(event.target.files?.[0]); setError(undefined); }} />}
        </div>
        <fieldset className="transcription-payer">
          <legend>{t("payer")}</legend>
          {(["personal", "drive"] as const).map(scope => <label key={scope}>
            <input type="radio" name="payer" value={scope} checked={payer === scope}
              disabled={scope === "drive" && !credits.allowed}
              onChange={() => { setPayer(scope); setError(undefined); }} />
            <span>{t(scope)}</span><strong>{credits[scope]}</strong>
          </label>)}
          {!credits.allowed && <small>{t("denied")}</small>}
        </fieldset>
        <p>{t("rate")}</p>
        <div role="status">
          {pages && <strong>{messages("transcription.quote", { pages, amount: pages })}</strong>}
          {!active && !ready && insufficient && <p>{t("insufficient")}</p>}
        </div>
        {!local && <p>{t("disclosure")}</p>}
        <div><button type="submit" className="primary-button" disabled={!pages || insufficient || (payer === "drive" && !credits.allowed)}>{t("start")}</button></div>
      </fieldset>
    </form>
    {visibleError && <p role="alert">{t(visibleError)}</p>}
    {job && <section className="transcription-result" aria-label={t("result")}>
      <p role="status">{t(job.state)}</p>
      <div className="transcription-actions">
        {active && <button type="button" className="secondary-button" disabled={busy} onClick={() => void cancel()}>{t("cancel")}</button>}
        {ready && <>
          <button type="button" className="secondary-button" onClick={() => setPreview(value => !value)}>{t(preview ? "closePreview" : "preview")}</button>
          <button type="button" className="secondary-button" onClick={() => void download()}>{t("download")}</button>
        </>}
      </div>
      {ready && preview && <TranscriptionPreview key={jobId} url={`${jobUrl}/musicxml`} />}
    </section>}
  </>;
}

async function readResult(url: string, signal: AbortSignal) {
  const { response, body } = await diagnosticRead(url, { signal, cache: "no-store" }, readBody);
  if (!response.ok || !body) throw new Error("result_unavailable");
  return { bytes: body, type: response.headers.get("Content-Type") ?? "" };
}

function TranscriptionPreview({ url }: { url: string }) {
  const t = useTranscriptionMessages();
  const container = useRef<HTMLDivElement>(null), viewport = useRef<HTMLDivElement>(null);
  const [session, setSession] = useState<PlayerSession | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let player: PlayerSession | undefined;
    void readResult(url, controller.signal).then(({ bytes }) => {
      if (controller.signal.aborted || !container.current) return;
      player = createPlayerSession(container.current, bytes, { scrollElement: viewport.current ?? undefined });
      setSession(player);
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => { controller.abort(); player?.dispose(); };
  }, [url, attempt]);
  return <div className="transcription-preview">
    <MusicXmlPractice embedded embeddedTitle={t("preview")} session={session} error={error ? t("resultError") : null}
      container={container} viewport={viewport} retry={() => { setSession(null); setError(false); setAttempt(value => value + 1); }} />
  </div>;
}
