import { useMessages } from "../../i18n";
import { TaskHeader } from "../components/task-header";

export default function FaqPage() {
  const t = useMessages("system");
  const intro = useMessages("public-intro");
  return <div className="privacy-page">
    <TaskHeader title={t("installFaq.label")} backTo="/" />
    <main className="privacy-document">
      <header className="privacy-document__header">
        <h2>{t("installFaq.question")}</h2>
        <p>{intro("home.installFirst")}</p>
        <a href="/app/install">{intro("home.openInstall")}</a>
      </header>
      <section>
        <h2>{t("installFaq.more")}</h2>
        <ul>
          <li>{t("installFaq.safari")}</li>
          <li>{t("installFaq.other")}</li>
        </ul>
        <p>{t("installFaq.pwa")}</p>
        <p>{t("installFaq.apk")}</p>
        <p>{t("installFaq.missing")}</p>
      </section>
    </main>
  </div>;
}
