import { useMessages } from "../../i18n";
import { useState } from "react";
import { useLocation } from "react-router-dom";
import { TaskHeader } from "../components/task-header";
import { UpdateDetails } from "../components/reload-prompt";
import { usePageRecoveryStatus } from "../updates/use-update-status";
import "../support-pages.css";

export default function AboutPage() {
  const t = useMessages("common");
  const { state } = useLocation();
  return <div className="app-page support-page"><TaskHeader title={t("about")} backTo="/drives" />
    <main className="support-shell about-shell">
      {state?.recoverPlayer === true && <PlaybackRecovery />}
      <UpdateDetails />
    </main>
  </div>;
}

function PlaybackRecovery() {
  const t = useMessages("entry");
  const [requested, setRequested] = useState(false);
  const status = usePageRecoveryStatus();
  return <section className="support-update app-version-panel" aria-labelledby="playback-recovery-heading">
    <h2 id="playback-recovery-heading">{t("about.recovery")}</h2>
    <p>{t("about.recoveryHint")}</p>
    <button className="primary-button" type="button" disabled={requested && status.phase !== 'offline'} onClick={() => {
      setRequested(true);
      window.dispatchEvent(new Event('same-page-recover-page'));
    }}>{t("about.reload")}</button>
    {requested && <p role="status">{status.message}</p>}
  </section>;
}
