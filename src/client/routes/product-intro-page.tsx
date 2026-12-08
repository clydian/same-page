import { useLocation, useParams } from "react-router-dom";
import { useMessages } from "../../i18n";
import { useProductIntro } from "../components/use-product-intro";
import { ProductFeatureSections } from "../components/product-feature-sections";
import { TaskHeader } from "../components/task-header";

export function ProductIntroPage() {
  const t = useMessages("entry");
  const common = useMessages("common");
  const intro = useProductIntro();
  const { choirId } = useParams();
  const { search } = useLocation();
  const settingsPath = `${choirId ? `/choirs/${encodeURIComponent(choirId)}` : ""}/mine${search}`;

  return <div className="app-page product-intro-page">
    <TaskHeader title={t("about.product")} backTo={settingsPath} backBehavior="parent" />
    <main className="page-shell product-intro-content">
      {intro.pending ? <p role="status">{common("routeLoading", { title: t("about.product") })}</p>
        : <ProductFeatureSections {...intro} />}
    </main>
  </div>;
}
