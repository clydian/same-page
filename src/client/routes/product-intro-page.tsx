import { useLocation, useParams } from "react-router-dom";
import { useMessages } from "../../i18n";
import { useProductIntro } from "../components/use-product-intro";
import { ProductFeatureSections, ProductIntroStatus } from "../components/product-feature-sections";
import { TaskHeader } from "../components/task-header";

export function ProductIntroPage() {
  const t = useMessages("entry");
  const { content, pending, retry } = useProductIntro();
  const { choirId } = useParams();
  const { search } = useLocation();
  const settingsPath = `${choirId ? `/choirs/${encodeURIComponent(choirId)}` : ""}/mine${search}`;

  return <div className="app-page product-intro-page">
    <TaskHeader title={t("about.product")} backTo={settingsPath} backBehavior="parent" />
    <main className="page-shell product-intro-content">
      {content ? <ProductFeatureSections content={content} /> : <ProductIntroStatus pending={pending} retry={retry} />}
    </main>
  </div>;
}
