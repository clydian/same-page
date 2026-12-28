import { useMessages } from "../../i18n";
import { TaskHeader } from "../components/task-header";

export default function FaqPage() {
  const common = useMessages("common");
  const t = useMessages("system");
  const practice = useMessages("practice");
  const intro = useMessages("public-intro");
  return <div className="privacy-page">
    <TaskHeader title={t("installFaq.label")} backTo="/" />
    <main className="privacy-document">
      <header className="privacy-document__header">
        <h2>{t("installFaq.question")}</h2>
        <p>{intro("home.installFirst")}</p>
        <a className="primary-button" href="/app/install">{intro("home.openInstall")}</a>
      </header>
      <section>
        <h2>{intro("home.shortcutQuestion")}</h2>
        <p>{intro("home.shortcutAnswer")}</p>
        <details>
          <summary>{t("installFaq.more")}</summary>
          <ul>
            <li>{t("installFaq.safari")}</li>
            <li>{t("installFaq.other")}</li>
          </ul>
          <p>{t("installFaq.pwa")}</p>
          <p>{t("installFaq.apk")}</p>
          <p>{t("installFaq.missing")}</p>
        </details>
      </section>
      <section>
        <h2>{intro("home.microphoneQuestion")}</h2>
        <p>{practice("sight.microphoneAccessHint")} {intro("home.microphoneAnswer", { restart: practice("pitchMonitor.restart") })}</p>
        <p><a href="/help/mic">{practice("sight.microphoneHelp")}</a></p>
      </section>
      <p><a href="/help">{common("help")}</a></p>
    </main>
  </div>;
}
