import { Search } from "lucide-react";
import { useLayoutEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { useAppLocale, useMessages } from "../../i18n";
import { TaskHeader } from "../components/task-header";
import bar from "../assets/help/reader-bar.png?no-inline";
import layer from "../assets/help/personal-layer.png";
import { Manual } from "./manual";

export default function HelpPage() {
  const t = useMessages("entry");
  const intro = useMessages("public-intro");
  const system = useMessages("system");
  const practice = useMessages("practice");
  const [query, setQuery] = useState("");
  const { locale } = useAppLocale();
  const { hash, key } = useLocation();
  useLayoutEffect(() => {
    const target = document.getElementById(hash.slice(1));
    if (target) { target.focus({ preventScroll: true }); target.scrollIntoView(); }
  }, [hash, key]);
  return <div className="privacy-page">
    <TaskHeader title={t("about.manual")} backTo="/" />
    <Manual t={t} bar={bar} layer={locale === "zh-Hans" ? layer : undefined} query={query}
      links={{ install: intro("home.openInstall"), faq: system("installFaq.label"), mic: practice("sight.microphoneHelp") }}
      search={<label className="manual-search">
        <Search size={20} aria-hidden="true" />
        <input type="search" aria-label={t("help.search")} placeholder={t("help.search")}
          value={query} onChange={event => setQuery(event.target.value)} />
      </label>} />
  </div>;
}
