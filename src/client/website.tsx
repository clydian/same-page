import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes, useLocation } from "react-router-dom";
import { applyLocale, getInitialLocale } from "../i18n/browser-locale";
import { loadLocale } from "../i18n/catalogs";
import { siteOrigin, sitePages, sitePath } from "../shared/website-pages";
import { sourceLocale } from "../i18n/locales";
import { AppLocaleProvider } from "../i18n/provider";
import { MarketingHome } from "./routes/marketing-home";
import FaqPage from "./routes/faq-page";
import HelpPage from "./routes/help-page";
import PolicyPage from "./routes/policy-pages";
import { lazy, Suspense, useEffect } from "react";
import { LoadingStatus } from "./components/loading-status";
import MicrophoneGuide from "./routes/microphone-guide";
import { OrdinaryPage } from "./components/ordinary-page";
import { NavigationProvider } from "./navigation/navigation";
import { FeedbackToastProvider } from "./components/feedback-toast";
import { TaskHeader } from "./components/task-header";
import { useMessages } from "../i18n";
import "./styles.css";
import "./appearance/appearance.css";

const PrivacyPage = lazy(() => import("./routes/privacy-page"));

export function Website() {
  const common = useMessages("common");
  const t = useMessages("language");
  const { pathname } = useLocation();
  useEffect(() => {
    if (sitePages.some(item => item.path === pathname)) return;
    const heading = document.querySelector("h1")?.textContent;
    if (heading) document.title = heading + " · " + common("appTitle");
    document.querySelector('link[rel="canonical"]')?.setAttribute("href", siteOrigin + pathname.replace(/\/$/, ""));
  }, [pathname, common]);
  return <FeedbackToastProvider><OrdinaryPage><Routes>
    {sitePages.map(({ path, guide }) => <Route key={path} path={path} element={<MarketingHome guide={guide} />} />)}
    <Route path="/faq" element={<FaqPage />} />
    <Route path="/help" element={<HelpPage />} />
    <Route path="/help/mic" element={<MicrophoneGuide />} />
    <Route path="/privacy" element={<div className="privacy-page">
      <TaskHeader title={t("privacy")} backTo="/" />
      <Suspense fallback={<LoadingStatus>{common("routeLoading", { title: t("privacy") })}</LoadingStatus>}>
        <PrivacyPage />
      </Suspense>
    </div>} />
    {(["pricing", "terms", "refunds"] as const).map(kind =>
      <Route key={kind} path={"/" + kind} element={<PolicyPage kind={kind} />} />)}
  </Routes></OrdinaryPage></FeedbackToastProvider>;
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
void loadLocale(preferred).then(loaded => {
  // A failed locale chunk must not overwrite a complete translated document.
  if (!loaded && page && document.querySelector("#root main")) return;
  const locale = loaded ? preferred : sourceLocale;
  applyLocale(locale);
  createRoot(document.getElementById("root")!).render(
    <AppLocaleProvider initialLocale={locale} initialLoadFailed={!loaded}
      onLanguageChange={page ? next => location.assign(sitePath(next, page?.guide)) : undefined}>
      <BrowserRouter><NavigationProvider><Website /></NavigationProvider></BrowserRouter>
    </AppLocaleProvider>,
  );
});
