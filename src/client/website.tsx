import { createRoot, hydrateRoot } from "react-dom/client";
import { BrowserRouter, useLocation } from "react-router-dom";
import { getInitialLocale } from "../i18n/browser-locale";
import { loadLocale } from "../i18n/catalogs";
import { sitePages, sitePath } from "../shared/website-pages";
import { sourceLocale } from "../i18n/locales";
import { AppLocaleProvider } from "../i18n/provider";
import { MarketingHome } from "./routes/marketing-home";
import { lazy, Suspense } from "react";
import { LoadingStatus } from "./components/loading-status";
import { OrdinaryPage } from "./components/ordinary-page";
import { NavigationProvider } from "./navigation/navigation";
import { useMessages } from "../i18n";
import "./styles.css";
import "./appearance/appearance.css";

const loadSupport = () => import("./website-support");
const WebsiteSupport = lazy(loadSupport);

export function Website() {
  const common = useMessages("common");
  const { pathname } = useLocation();
  return <OrdinaryPage>
    {sitePages.some(item => item.path === pathname) ? <MarketingHome /> :
      <Suspense fallback={<LoadingStatus>{common("routeLoading", { title: common("appTitle") })}</LoadingStatus>}>
        <WebsiteSupport />
      </Suspense>}
  </OrdinaryPage>;
}

// A pasted fragment on an already open home page skips the HTML bootstrap.
window.addEventListener("hashchange", () => {
  const url = new URL(location.href);
  if (url.pathname !== "/" || !new URLSearchParams(url.hash.slice(1)).has("invite")) return;
  url.pathname = "/app/";
  url.searchParams.set("join", "1");
  location.replace(url);
});

const page = sitePages.find(item => item.path === location.pathname);
const preferred = page && page.path !== "/" ? page.locale : getInitialLocale();
void loadLocale(preferred).then(async loaded => {
  // A failed locale chunk must not overwrite a complete translated document.
  const root = document.getElementById("root")!;
  const prerendered = page && root.querySelector("[data-public-home]");
  if (!loaded && prerendered) return;
  // Keep the readable manual in place while the interactive route downloads.
  if (root.querySelector(".manual")) {
    try { await loadSupport(); } catch { return; }
  }
  const locale = loaded ? preferred : sourceLocale;
  const app = (
    <AppLocaleProvider initialLocale={locale} initialLoadFailed={!loaded}
      onLanguageChange={page ? next => location.assign(sitePath(next)) : undefined}>
      <BrowserRouter><NavigationProvider><Website /></NavigationProvider></BrowserRouter>
    </AppLocaleProvider>
  );
  if (prerendered) hydrateRoot(root, app);
  else createRoot(root).render(app);
});
