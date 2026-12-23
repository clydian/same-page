import { lazy, Suspense, useEffect } from "react";
import { Route, Routes, useLocation } from "react-router-dom";
import { siteOrigin } from "../shared/website-pages";
import { useMessages } from "../i18n";
import FaqPage from "./routes/faq-page";
import HelpPage from "./routes/help-page";
import PolicyPage from "./routes/policy-pages";
import { LoadingStatus } from "./components/loading-status";
import MicrophoneGuide from "./routes/microphone-guide";
import { FeedbackToastProvider } from "./components/feedback-toast";
import { TaskHeader } from "./components/task-header";

const PrivacyPage = lazy(() => import("./routes/privacy-page"));

export default function WebsiteSupport() {
  const common = useMessages("common");
  const t = useMessages("language");
  const { pathname } = useLocation();
  useEffect(() => {
    const heading = document.querySelector("h1")?.textContent;
    if (heading) document.title = heading + " · " + common("appTitle");
    document.querySelector('link[rel="canonical"]')?.setAttribute("href", siteOrigin + pathname.replace(/\/$/, ""));
  }, [pathname, common]);
  return <FeedbackToastProvider><Routes>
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
  </Routes></FeedbackToastProvider>;
}
