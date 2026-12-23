import type { ReactNode } from "react";
import type { AppMessageKey, AppFeature } from "../../i18n/catalog-keys";
import { localeNames, supportedLocales, type AppLocale } from "../../i18n/locales";
import { sitePath } from "../../shared/website-pages";
import { HeaderView } from "../components/header-view";
import { Hero } from "./marketing-hero";

type Messages<F extends AppFeature> = (key: AppMessageKey<F>) => string;

// The build and the browser share the entire first render, including text boundaries.
export function MarketingPage({ locale, common, system, entry, intro, screens, signedIn, alt, language, menu, children }: {
  locale: AppLocale;
  common: Messages<"common">;
  system: Messages<"system">;
  entry: Messages<"entry">;
  intro: Messages<"public-intro">;
  screens: string;
  signedIn?: boolean;
  alt?: string;
  language?: ReactNode;
  menu?: (links: { path: string; name: string }[]) => ReactNode;
  children?: ReactNode;
}) {
  const links = [
    { path: "/pricing", name: common("pricing") },
    { path: "/faq", name: system("installFaq.label") },
    { path: "/app/install", name: system("installEntry.install") },
  ];
  return <div className="marketing-page" data-public-home="">
    <HeaderView locale={locale} homeHref={sitePath(locale)} label={common("brandHome")} brand={common("brandChinese")}
      actions={<>
        {links.map(link => <a className="home-link" key={link.path} href={link.path}>{link.name}</a>)}
        {language}
        <a className="home-login" data-signed-in={signedIn || undefined} href={signedIn ? "/app/drives" : "/app/login"}>
          {entry(signedIn ? "home.myDrives" : "drive.login")}
        </a>
        {menu?.(links)}
      </>}
    />
    <main className="marketing-content">
      <Hero {...{ entry, intro, signedIn, screens }} alt={alt ?? intro("metadata.title")} />
      {children || (
        <div className="home-summary">
          <h2>{intro("home.notes")}</h2><p>{intro("home.examples.shared.description")} {intro("home.examples.personal.description")}</p>
          <h2>{intro("home.player")}</h2><p>{intro("home.volume")} {intro("home.loop")}</p>
          <h2>{intro("home.practice")}</h2><p>{intro("showcase.practice.singing.description")} {intro("showcase.practice.rhythm.description")}</p>
        </div>
      )}
    </main>
    <nav className="home-languages">
      <a href="/help">{common("help")}</a>
      {supportedLocales.map(other => <a key={other} lang={other} href={sitePath(other)}>{localeNames[other]}</a>)}
    </nav>
  </div>;
}
