import { createPlayerSession, type PlayerSession } from "@same-page/player";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { useMessages } from "../../i18n";
import type practiceMessages from "../../i18n/messages/zh-Hans/practice.json";
import { transcriptionJobSchema, transcriptionPdfLimit, type TranscriptionJob } from "../../shared/transcription";
import { useApplicationIdentity } from "../auth/application-identity";
import { TaskHeader } from "../components/task-header";
import { MusicXmlPractice } from "../playback/musicxml-practice";
import "./transcription.css";

type Score = { id: string; name: string; versionId: string };
type ScoreList = { state: "loading" | "failed"; scores?: undefined } | { state: "ready"; scores: Score[] };
type ErrorMessage = "inputError" | "requestError" | "unavailable" | "resultError";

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
  const [job, setJob] = useState<TranscriptionJob>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorMessage>();
  const [preview, setPreview] = useState(false);
  const lifetime = useRef<AbortController | null>(null);
  const jobId = job?.id;
  const state = job?.state;
  const jobUrl = `${base}/${jobId}`;
  const active = state === "running";
  const ready = state === "ready";
  const score = scores.scores?.find(item => item.id === scoreId);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void fetch(base, { signal: controller.signal, cache: "no-store" }).then(async response => {
      if (!response.ok) throw new Error("unavailable");
      const data: { scores: Score[] } = await response.json();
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
        const response = await fetch(jobUrl, { signal: controller.signal, cache: "no-store" });
        if ([401, 403, 404].includes(response.status)) {
          if (!controller.signal.aborted) setJob(current => current?.id === jobId ? { id: jobId, state: "revoked" } : current);
          return;
        }
        if (!response.ok) throw new Error("status_failed");
        const next = transcriptionJobSchema.parse(await response.json());
        if (!controller.signal.aborted) setJob(current => current?.id === jobId && current.state !== "cancelled" ? next : current);
      } catch {
        if (!controller.signal.aborted) setError("requestError");
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void check(), ready ? 3000 : 600);
      }
    };
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [jobId, jobUrl, active, ready]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const signal = lifetime.current?.signal;
    if (!signal || busy || active || (source === "library" ? !score : !file)) return;
    if (source === "upload" && file && (file.size === 0 || file.size > transcriptionPdfLimit)) {
      setError("inputError");
      return;
    }
    setBusy(true);
    setError(undefined);
    setJob(undefined);
    setPreview(false);
    try {
      const response = await fetch(base, {
        method: "POST", signal,
        headers: { "Content-Type": source === "library" ? "application/json" : "application/pdf", "X-Same-Page-Owner-User-Id": userId },
        body: source === "library" ? JSON.stringify({ scoreId: score?.id, versionId: score?.versionId }) : file,
      });
      if (signal.aborted) return;
      if (response.ok) setJob(transcriptionJobSchema.parse(await response.json()));
      else setError([400, 413, 415].includes(response.status) ? "inputError" : response.status === 403 ? "unavailable" : "requestError");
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
      const response = await fetch(jobUrl, { method: "DELETE", signal });
      if (!response.ok) throw new Error("cancel_failed");
      if (!signal.aborted) setJob({ id: job.id, state: "cancelled" });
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
      const result = await fetch(`${jobUrl}/musicxml`, { signal, cache: "no-store" });
      if (!result.ok) throw new Error("result_unavailable");
      const blob = await result.blob();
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

  if (scores.state !== "ready") return <p role="status">{t(scores.state === "loading" ? "loading" : "unavailable")}</p>;
  return <>
    <p className="transcription-local-note">{t("localFixture")}</p>
    <form onSubmit={event => void submit(event)} className="transcription-form">
      <fieldset disabled={busy || active}>
        <div className="transcription-field"><label htmlFor={`${field}-source`}>{t("source")}</label>
        <select id={`${field}-source`} value={source} onChange={event => { setSource(event.target.value); setError(undefined); }}>
          <option value="library">{t("library")}</option>
          <option value="upload">{t("upload")}</option>
        </select></div>
        <div className="transcription-field"><label htmlFor={`${field}-pdf`}>{t("pdf")}</label>
        {source === "library" ? <select id={`${field}-pdf`} value={scoreId} required onChange={event => setScoreId(event.target.value)}>
          <option value="">{t(scores.scores.length ? "choosePdf" : "noPdf")}</option>
          {scores.scores.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select> : <input id={`${field}-pdf`} type="file" accept=".pdf,application/pdf" required
          onChange={event => { setFile(event.target.files?.[0]); setError(undefined); }} />}
        </div>
        <p>{t("disclosure")}</p>
        <div><button type="submit" className="primary-button" disabled={source === "library" ? !score : !file}>{t("start")}</button></div>
      </fieldset>
    </form>
    {error && <p role="alert">{t(error)}</p>}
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

function TranscriptionPreview({ url }: { url: string }) {
  const t = useTranscriptionMessages();
  const container = useRef<HTMLDivElement>(null), viewport = useRef<HTMLDivElement>(null);
  const [session, setSession] = useState<PlayerSession | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let player: PlayerSession | undefined;
    void fetch(url, { signal: controller.signal, cache: "no-store" }).then(async response => {
      if (!response.ok) throw new Error("result_unavailable");
      const bytes = new Uint8Array(await response.arrayBuffer());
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
