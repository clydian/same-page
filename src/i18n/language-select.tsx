import { Languages } from "lucide-react";
import { useAppLocale, useMessages } from "./context";
import { isAppLocale, localeNames, supportedLocales } from "./locales";
import "./language-select.css";

export function LanguageSelect({ showLabel = false, className = "" }: { showLabel?: boolean; className?: string }) {
  const { locale, setLocale, requestedLocale, loadFailed } = useAppLocale();
  const t = useMessages("language");
  return <label className={`app-language-select ${className}`} data-labeled={showLabel || undefined}>
    <Languages size={18} aria-hidden="true" />
    {showLabel && <span>{t("label")}</span>}
    <select aria-label={t("label")} aria-busy={requestedLocale !== null} value={requestedLocale ?? locale} onChange={(event) => {
      if (isAppLocale(event.target.value)) setLocale(event.target.value);
    }}>
      {supportedLocales.map((option) =>
        <option key={option} value={option} lang={option}>{localeNames[option]}</option>
      )}
    </select>
    {loadFailed && <span className="app-language-error" role="status">{t("loadFailed")}</span>}
  </label>;
}
