import type { MouseEventHandler, ReactNode } from "react";
import type { AppLocale } from "../../i18n/locales";
import { assetUrl } from "../../shared/asset-url";

export type HeaderProps = { homeHref?: string; actions?: ReactNode; onHome?: MouseEventHandler<HTMLAnchorElement> };

export function HeaderView({ actions, onHome, homeHref = "/?home=1", locale, label, brand }: HeaderProps & {
  locale: AppLocale; label: string; brand: string;
}) {
  const chineseBrand = locale === "zh-Hans" || locale === "zh-Hant-TW";
  return (
    <header className="app-header">
      <a className="brand-link" href={homeHref} aria-label={label} onClick={onHome}>
        <img src={assetUrl("icon-192.png")} alt="" width="44" height="44" />
        {chineseBrand && <span className="brand-name-zh" lang={locale}>{brand}</span>}
        <span className={chineseBrand ? "brand-name-en" : undefined} lang="en">Same Page</span>
      </a>
      <nav className="app-header__actions">
        {actions}
      </nav>
    </header>
  );
}
