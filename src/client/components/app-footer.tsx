import { useMessages } from "../../i18n";
import { LanguageSelect } from "./language-select";
import { connectionsEnabled, connectionWebsites } from "../connection/connection";

export function AppFooter({ showPolicies = false }: { showPolicies?: boolean }) {
  const t = useMessages("common");
  return (
    <footer className="app-footer">
      <nav aria-label={t("productInfo")}>
        <a href="/help">{t("help")}</a>
        <a href="/app/about">{t("about")}</a>
        {showPolicies && <>
          <a href="/pricing">{t("pricing")}</a>
          <a href="/terms">{t("terms")}</a>
          <a href="/refunds">{t("refunds")}</a>
        </>}
        <a href="/privacy">{t("privacy")}</a>
        {connectionsEnabled && <a href={connectionWebsites.backup} target="_blank" rel="noopener noreferrer">{t("backup")}</a>}
      </nav>
      <LanguageSelect />
    </footer>
  );
}
