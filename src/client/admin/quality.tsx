import { useEffect, useState } from "react";
import { useMessages } from "../../i18n";
import type { QualityReport } from "../../shared/quality";
import { adminFetch } from "./api";

export function Quality({ onError }: { onError: (error: unknown) => void }) {
  const t = useMessages("system");
  const [report, setReport] = useState<QualityReport>();
  useEffect(() => {
    const controller = new AbortController();
    void adminFetch("/quality", { signal: controller.signal }).then(r => r.json())
      .then(setReport).catch(error => { if (!controller.signal.aborted) onError(error); });
    return () => controller.abort();
  }, [onError]);
  return <section aria-busy={!report}>
    <h1 className="admin-title">{t("quality.title")}</h1>
    <p>{t("quality.hint")}</p>
    {report && <>
      <h2>{t("quality.traces")}</h2>
      {!report.samples.length && <p>{t("quality.empty")}</p>}
      {report.samples.map((sample, index) => <article key={index} className="quality-trace">
        <strong>{sample.lane === "random" ? t("quality.random") : t("quality.focus")}</strong>
        {" · "}{sample.build} · {sample.mode}
        <ol>{sample.spans.map((s,i) => <li key={i}>
          <small>+{(s.start / 10).toFixed(1)}s {s.file ? `#${s.file}` : ""}</small>{" "}
          {s.operation} → <b>{s.result}</b> <small>{s.duration*100} ms · {s.network}</small>
        </li>)}</ol>
      </article>)}
      <h2>{t("quality.random")}</h2>
      {!report.rows.length ? <p>{t("quality.empty")}</p> : <div className="admin-table"><table>
        <thead><tr>{(["day","build","mode","operation","result","count","mean"] as const).map(k =>
          <th key={k}>{t(`quality.${k}`)}</th>)}</tr></thead>
        <tbody>{report.rows.map((r,i) => <tr key={i}>
          <td>{r.day}</td><td>{r.build}</td><td>{r.mode}</td><td>{r.operation}</td>
          <td>{r.result}</td><td>{r.n}</td><td>{r.ms} ms</td>
        </tr>)}</tbody>
      </table></div>}
    </>}
  </section>;
}
