import { useLayoutEffect } from "react";
import { Button } from "react-aria-components";
import { Link, Navigate, useLocation } from "react-router-dom";
import { useAppLocale, useMessages } from "../../i18n";
import { authClient } from "../auth/auth-client";
import { sitePath, type Guide } from "../../shared/website-pages";
import { GuideLinks, Hero, RehearsalGuide } from "./rehearsal-guides";
import { AppHeader } from "../components/app-header";
import { AppFooter } from "../components/app-footer";
import { useProductIntro } from "../components/use-product-intro";
import { LanguageSelect } from "../components/language-select";

import screens from "../assets/home/choir-devices.webp";
import { Menu as MenuIcon } from "lucide-react";
import { MenuTrigger, Popover, MenuItem } from "react-aria-components";
import { Menu } from "../navigation/overlays";
import { HomeFeatures } from "./home-features";
import "./home-features.css";
import "./marketing-home.css";

export function MarketingHome({ guide }: { guide?: Guide }) {
  const { locale } = useAppLocale();
  const practice = useMessages("practice");
  const session = authClient.useSession();
  const t = useMessages("entry");
  const { hash, search } = useLocation();
  const content = useProductIntro();
  const common = useMessages("common");
  const system = useMessages("system");
  const intro = useMessages("public-intro");
  useLayoutEffect(() => {
    if (guide) return;
    document.title = intro("guides.title");
    document.querySelector('meta[name="description"]')?.setAttribute("content", intro("guides.summary").replaceAll("\n", " "));
  }, [guide, intro]);
  if (hash === "#faq") return <Navigate replace to={{ pathname: "/faq", search }} />;
  const links = [
    { path: "/pricing", name: common("pricing") },
    { path: "/faq", name: system("installFaq.label") },
    { path: "/app/install", name: system("installEntry.install") },
  ];
  return (
    <><div className="marketing-page" data-public-home="">
      <AppHeader homeHref={sitePath(locale)}
        actions={<>
          {links.map(link => <Link className="home-link" key={link.path} reloadDocument to={link.path}>{link.name}</Link>)}
          <LanguageSelect />
          {!session.data?.user && !session.isPending && <Link className="home-login" reloadDocument to="/app/login">{t("drive.login")}</Link>}
          <MenuTrigger>
            <Button className="home-menu" aria-label={common("mainNavigation")}><MenuIcon size={21} /></Button>
            <Popover placement="bottom end" className="file-menu-popover">
              <Menu onAction={path => window.location.assign(String(path))}>
                {links.map(link => <MenuItem key={link.path} id={link.path}>{link.name}</MenuItem>)}
              </Menu>
            </Popover>
          </MenuTrigger>
        </>}
      />

      {guide ? <RehearsalGuide guide={guide} locale={locale} intro={intro} entry={t} practice={practice} /> :
      <main className="marketing-content">
        <Hero entry={t} intro={intro} signedIn={Boolean(session.data?.user)} screens={screens} alt={content.overview.alt} />
        <GuideLinks locale={locale} intro={intro} />
        <HomeFeatures content={content} />
        <section className="home-install" aria-labelledby="home-install-title">
          <h2 id="home-install-title">{intro("home.closing")}</h2>
          <a className="primary-button" href="/app/install">{system("installEntry.install")}</a>
        </section>
      </main>}

    </div><AppFooter showPolicies /></>
  );
}
