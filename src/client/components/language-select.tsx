import { Check, ChevronDown, Globe } from "lucide-react";
import { useId } from "react";
import { Button, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import { useAppLocale, useMessages } from "../../i18n";
import { isAppLocale, localeNames, supportedLocales } from "../../i18n/locales";
import { Menu } from "../navigation/overlays";

import "./language-select.css";

const codes: Record<keyof typeof localeNames, string> = {
  "zh-Hans": "zh-Hans",
  "zh-Hant-TW": "zh-Hant",
  en: "EN",
  ja: "JA",
  ko: "KO",
  "es-419": "ES",
  "pt-BR": "PT",
  de: "DE",
  fr: "FR",
  it: "IT",
};

export function LanguageSelect({ settings = false }: { settings?: boolean }) {
  const t = useMessages("language");
  const { locale, requestedLocale, loadFailed, setLocale } = useAppLocale();
  const current = requestedLocale ?? locale;
  const valueId = useId();

  return (
    <div className={settings ? "workspace-language" : "app-language-select"}>
      <MenuTrigger>
        <Button
          className={settings ? "workspace-settings-row workspace-language-trigger" : "language-trigger"}
          aria-label={t("label")}
          aria-describedby={valueId}
          aria-busy={requestedLocale !== null}
          data-update-busy={requestedLocale ? "true" : undefined}
        >
          <Globe size={18} aria-hidden="true" />
          {settings && <span>{t("label")}</span>}
          <span hidden id={valueId} lang={current}>
            {localeNames[current]}
          </span>
          <small className="workspace-language-current">{codes[current]}</small>
          <ChevronDown className="workspace-language-chevron" size={16} aria-hidden="true" />
        </Button>
        <Popover className="file-menu-popover workspace-language-popover" placement="bottom end">
          <Menu
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={[current]}
            onAction={(key) => {
              if (isAppLocale(key) && current !== key) setLocale(key);
            }}
          >
            {supportedLocales.map((option) => (
              <MenuItem key={option} id={option} textValue={localeNames[option]}>
                <small aria-hidden="true">{codes[option]}</small>
                <span lang={option}>{localeNames[option]}</span>
                {option === current && <Check size={16} aria-hidden="true" />}
              </MenuItem>
            ))}
          </Menu>
        </Popover>
      </MenuTrigger>
      {loadFailed && (
        <p className="workspace-language-error" role="status">
          {t("loadFailed")}
        </p>
      )}
    </div>
  );
}
