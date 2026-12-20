import { useEffect, useState } from "react";
import { qualityConsent, setQualityConsent } from "./quality";
import { useMessages } from "../../i18n";
import { TaskHeader } from "../components/task-header";
import { DiagnosticReportForm } from "./diagnostic-report-form";

export default function DiagnosticsPage() {
  const t = useMessages("system");
  return <div className="app-page support-page">
    <TaskHeader title={t("diagnosticsPage.title")} backTo="/help" />
    <main className="support-shell feedback-shell">

      <header className="support-intro"><p className="support-kicker">{t("diagnosticsPage.kicker")}</p><h2>{t("diagnosticsPage.heading")}</h2><p>{t("diagnosticsPage.intro")}</p></header>
      {import.meta.env.VITE_QUALITY_ENABLED === "true" && <QualityPreference />}
      <DiagnosticReportForm />
      <details className="support-details diagnostic-help"><summary>{t("diagnosticsPage.help")}</summary><p>{t("diagnosticsPage.troubleshooting")}</p></details>

    </main>
  </div>;
}

function QualityPreference() {
  const t = useMessages("system");
  const [value, setValue] = useState(qualityConsent);
  useEffect(() => {
    const refresh = () => setValue(qualityConsent());
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, []);
  return <section className="quality-preference">
    <label><input type="checkbox" checked={value === true} disabled={value === null}
      aria-describedby="quality-notice" onChange={event => setValue(setQualityConsent(event.target.checked))} />
      {t("quality.share")}</label>
    <p id="quality-notice">{t("quality.notice")}</p>
    {value === null && <p role="status">{t("quality.unavailable")}</p>}
  </section>;
}
