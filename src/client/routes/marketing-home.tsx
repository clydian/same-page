import { useLayoutEffect } from "react";
import { Button } from "react-aria-components";
import { useIsSSR } from "react-aria";
import { Navigate, useLocation } from "react-router-dom";
import { getMessages, useAppLocale, sourceLocale } from "../../i18n";
import { authClient } from "../auth/auth-client";
import { MarketingPage } from "./marketing-page";
import "../settings/settings-ux.css";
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

// The session can resolve after someone has already tabbed to the static login link.
// React detaches the ref before removing that link, while it still owns focus.
function trackLogin(link: HTMLAnchorElement | null) {
  if (!link) return;
  return () => {
    if (document.activeElement === link) {
      document.querySelector<HTMLAnchorElement>(".hero-actions .primary-button")?.focus();
    }
  };
}

export function MarketingHome() {
  const hydrating = useIsSSR();
  const { locale: preferred } = useAppLocale();
  const { pathname, hash, search } = useLocation();
  // Only the neutral URL can have a different saved/browser language than its HTML.
  const locale = hydrating && pathname === "/" ? sourceLocale : preferred;
  const session = authClient.useSession();
  const t = getMessages(locale, "entry");
  const content = useProductIntro();
  const common = getMessages(locale, "common");
  const system = getMessages(locale, "system");
  const intro = getMessages(locale, "public-intro");
  useLayoutEffect(() => {
    document.title = intro("metadata.title");
    document.querySelector('meta[name="description"]')?.setAttribute("content", intro("metadata.summary").replaceAll("\n", " "));
  }, [intro]);
  if (!hydrating && hash === "#faq") return <Navigate replace to={{ pathname: "/faq", search }} />;
  return <>
    <MarketingPage {...{ locale, common, intro, system, screens }} entry={t}
      loginRef={trackLogin}
      signedIn={!hydrating && Boolean(session.data?.user)}
      alt={hydrating ? undefined : content.overview.alt}
      language={!hydrating && <LanguageSelect />}
      menu={hydrating ? undefined : links => (
        <MenuTrigger>
          <Button className="home-menu" aria-label={common("mainNavigation")}><MenuIcon size={21} /></Button>
          <Popover placement="bottom end" className="file-menu-popover">
            <Menu onAction={path => window.location.assign(String(path))}>
              {links.map(link => <MenuItem key={link.path} id={link.path}>{link.name}</MenuItem>)}
            </Menu>
          </Popover>
        </MenuTrigger>
      )}
    >
      {!hydrating && <>
        <HomeFeatures content={content} />
        <section className="home-install" aria-labelledby="home-install-title">
          <h2 id="home-install-title">{intro("home.closing")}</h2>
          <a className="primary-button" href="/app/install">{system("installEntry.install")}</a>
        </section>
      </>}
    </MarketingPage>
    {!hydrating && <AppFooter showPolicies />}
  </>;
}
