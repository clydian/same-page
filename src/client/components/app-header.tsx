import { useAppLocale, useMessages } from "../../i18n";
import { HeaderView, type HeaderProps } from "./header-view";
import "../settings/settings-ux.css";

export function AppHeader(props: HeaderProps) {
  const t = useMessages("common");
  const { locale } = useAppLocale();
  return <HeaderView {...props} locale={locale} label={t("brandHome")} brand={t("brandChinese")} />;
}
