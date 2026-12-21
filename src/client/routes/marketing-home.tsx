import { useLayoutEffect, useRef } from "react";
import { Button } from "react-aria-components";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useMessages } from "../../i18n";
import { authClient } from "../auth/auth-client";
import { createDriveHref, loginHref } from "../auth/login-return";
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

export function MarketingHome() {
  const session = authClient.useSession();
  const t = useMessages("entry");
  const { pathname } = useLocation();
  const content = useProductIntro();
  const common = useMessages("common");
  const system = useMessages("system");
  const intro = useMessages("public-intro");
  const navigate = useNavigate();
  const links = [
    { path: "/pricing", name: common("pricing") },
    { path: "/#faq", name: system("installFaq.label") },
    { path: "/app/install", name: system("installEntry.install") },
  ];
  return (
    <><div className="marketing-page" data-public-home={pathname === "/" ? "" : undefined}>
      <AppHeader
        actions={<>
          {links.map(link => <Link className="home-link" key={link.path} reloadDocument={link.path.startsWith("/app/")} to={link.path}>{link.name}</Link>)}
          <LanguageSelect />
          {!session.data?.user && !session.isPending && <Link className="home-login" reloadDocument to="/app/login">{t("drive.login")}</Link>}
          <MenuTrigger>
            <Button className="home-menu" aria-label={common("mainNavigation")}><MenuIcon size={21} /></Button>
            <Popover placement="bottom end" className="file-menu-popover">
              <Menu onAction={path => path === "/app/install" ? window.location.assign(path) : void navigate(String(path))}>
                {links.map(link => <MenuItem key={link.path} id={link.path}>{link.name}</MenuItem>)}
              </Menu>
            </Popover>
          </MenuTrigger>
        </>}
      />

      <main className="marketing-content">
        <section className="marketing-hero" aria-labelledby="page-title">
          <div className="marketing-hero__content">
            <h1 id="page-title">{content.title}</h1>
            <p className="hero-description">{content.summary}</p>
            <div className="hero-actions">
              {session.data?.user ? (
                <Link className="primary-button hero-cta" reloadDocument to="/app/drives">{t("home.myDrives")}</Link>
              ) : (
                <Link className="primary-button hero-cta" reloadDocument to={"/app" + loginHref(createDriveHref)}>{t("drive.create")}</Link>
              )}
            </div>
          </div>
          <img className="home-screens" src={screens} width={2520} height={1440} alt={content.overview.alt} fetchPriority="high" />
        </section>
        <HomeFeatures content={content} />
        <InstallFaq />
        <section className="home-install" aria-labelledby="home-install-title">
          <h2 id="home-install-title">{intro("home.closing")}</h2>
          <a className="primary-button" href="/app/install">{system("installEntry.install")}</a>
        </section>
      </main>

    </div><AppFooter showPolicies /></>
  );
}

function InstallFaq() {
  const intro = useMessages("public-intro");
  const t = useMessages("system");
  const { hash, key } = useLocation();
  const section = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (hash !== "#faq") return;
    section.current?.focus({ preventScroll: true });
    section.current?.scrollIntoView();
  }, [hash, key]);

  return (
    <section id="faq" ref={section} tabIndex={-1} className="home-faq" aria-labelledby="faq-title">
      <div className="deck">
        <div className="deckhead">
          <strong>{t("installFaq.label")}</strong>
          <h2 id="faq-title">{t("installFaq.question")}</h2>
        </div>
        <p>{intro("home.installFirst")}</p>
        <a className="primary-button" href="/app/install">{intro("home.openInstall")}</a>
      </div>
    </section>
  );
}
