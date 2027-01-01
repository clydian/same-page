import { useMessages } from "../../i18n";
import { TaskHeader } from "../components/task-header";
import { FaqContent } from "./faq-content";

export default function FaqPage() {
  const common = useMessages("common");
  const t = useMessages("system");
  const practice = useMessages("practice");
  const intro = useMessages("public-intro");
  return <div className="privacy-page">
    <TaskHeader title={t("installFaq.label")} backTo="/" />
    <FaqContent {...{ common, t, practice, intro }} />
  </div>;
}
