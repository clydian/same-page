import { ArrowLeft, FileText, MessageSquare, RotateCw } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { useMessages } from "../../i18n";
import "./route-failure.css";

export function RouteFailure({ title, back }: {
  title: string;
  back?: { to: string; label: string };
}) {
  const t = useMessages("common");
  const { pathname } = useLocation();
  const canGoBack = back && back.to !== pathname;
  const canReport = !/^\/diagnostics\/?$/i.test(pathname);

  return <div className="route-failure">
    <div className="route-failure__icon" aria-hidden="true"><FileText size={37} strokeWidth={1.5} /></div>
    <div className="route-failure__body">
      <div role="alert">
        <h2>{t("routeFailed", { title })}</h2>
      </div>
      <div className="route-failure__actions">
        <button className="primary-button" type="button" onClick={() => window.location.reload()}>
          <RotateCw size={17} aria-hidden="true" />{t("reload")}
        </button>
        {(canGoBack || canReport) && <div className="route-failure__links">
          {canGoBack && <Link to={back.to} state={{ home: true }}>
            <ArrowLeft size={16} aria-hidden="true" />{back.label}
          </Link>}
          {canReport && <Link to="/diagnostics">
            <MessageSquare size={15} aria-hidden="true" />{t("reportProblem")}
          </Link>}
        </div>}
      </div>
    </div>
  </div>;
}
