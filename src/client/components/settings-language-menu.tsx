import { Check, ChevronDown, Languages } from "lucide-react";
import { useId } from "react";
import { Button, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import { useAppLocale, useMessages } from "../../i18n";
import { isAppLocale, localeNames, supportedLocales } from "../../i18n/locales";
import { Menu } from "../navigation/overlays";

export function SettingsLanguageMenu() {
  const t = useMessages("language");
  const { locale, requestedLocale, loadFailed, setLocale } = useAppLocale();
  const current = requestedLocale ?? locale;
  const labelId = useId();
  const valueId = useId();

  return <div className="workspace-language">
    <MenuTrigger>
      <Button className="workspace-settings-row workspace-language-trigger"
        aria-labelledby={labelId} aria-describedby={valueId} aria-busy={requestedLocale !== null}>
        <Languages size={18} aria-hidden="true" />
        <span id={labelId}>{t("label")}</span>
        <small id={valueId} className="workspace-language-current" lang={current}>{localeNames[current]}</small>
        <ChevronDown className="workspace-language-chevron" size={16} aria-hidden="true" />
      </Button>
      <Popover className="file-menu-popover workspace-language-popover" placement="bottom end">
        <Menu selectionMode="single" disallowEmptySelection selectedKeys={[current]} onAction={key => {
          if (isAppLocale(key) && current !== key) setLocale(key);
        }}>
          {supportedLocales.map(option => <MenuItem key={option} id={option} textValue={localeNames[option]}>
            <span lang={option}>{localeNames[option]}</span>
            {option === current && <Check size={16} aria-hidden="true" />}
          </MenuItem>)}
        </Menu>
      </Popover>
    </MenuTrigger>
    {loadFailed && <p className="workspace-language-error" role="status">{t("loadFailed")}</p>}
  </div>;
}
