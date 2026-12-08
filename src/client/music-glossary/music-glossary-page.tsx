import { Search, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import { useMessages } from "../../i18n";
import { TaskHeader } from "../components/task-header";
import { glossaryCategories, glossaryEntries, normalizeGlossaryText, searchGlossary } from "./glossary-entries";
import "./music-glossary.css";

const sortOptions = ["alphabetical", "byCategory"] as const;
type Sort = (typeof sortOptions)[number];
type LocalizedEntry = (typeof glossaryEntries)[number] & { description: string };

function GlossaryList({ entries, grouped = false }: { entries: readonly LocalizedEntry[]; grouped?: boolean }) {
  const t = useMessages("glossary");
  const TermHeading = grouped ? "h3" : "h2";

  return <ul className="music-glossary-results" role="list" aria-label={t("results")}>
    {entries.map(entry => <li key={entry.id}>
      {!grouped && <p className="music-glossary-category">{t(`categories.${entry.category}`)}</p>}
      <TermHeading lang={entry.language}>{entry.term}</TermHeading>
      {entry.displayAliases.length > 0 && <p className="music-glossary-aliases">{entry.displayAliases.join(" · ")}</p>}
      <p className="music-glossary-description">{entry.description}</p>
    </li>)}
  </ul>;
}

export default function MusicGlossaryPage() {
  const t = useMessages("glossary");
  const { choirId } = useParams();
  const { search } = useLocation();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("alphabetical");
  const searchInput = useRef<HTMLInputElement>(null);
  const entries = useMemo(() => glossaryEntries.map(entry => {
    const description = t(`terms.${entry.id}`);
    return { ...entry, description, searchableDescription: normalizeGlossaryText(description) };
  }), [t]);
  const results = useMemo(() => searchGlossary(entries, query), [entries, query]);
  const backTo = `${choirId ? `/choirs/${choirId}` : ""}/tools${search}`;

  return <div className="app-page music-glossary">
    <TaskHeader title={t("title")} backTo={backTo} />
    <main className="page-shell music-glossary-main">
      <div className="music-glossary-controls">
        <div className="music-glossary-search">
          <Search size={20} aria-hidden="true" />
          <input type="search" ref={searchInput} aria-label={t("search")} placeholder={t("search")}
            value={query} onChange={event => setQuery(event.target.value)} autoComplete="off" spellCheck={false} />
          {query && <button type="button" aria-label={t("clear")} onClick={() => {
            setQuery("");
            searchInput.current?.focus();
          }}><X size={18} aria-hidden="true" /></button>}
        </div>
        <div className="music-glossary-toolbar">
          <div className="music-glossary-sort" role="group" aria-label={t("sort")}>
            {sortOptions.map(option => <button key={option} type="button" aria-pressed={sort === option}
              onClick={() => setSort(option)}>{t(option)}</button>)}
          </div>
          <details className="music-glossary-sources">
            <summary>{t("sources")}</summary>
            <a href="https://huggingface.co/datasets/anotona-music/music-theory-terms-100-languages/tree/e074283f5c75dcd588003294a76df18f2ad19905"
              target="_blank" rel="noreferrer">{t("termSource")}</a>
          </details>
        </div>
      </div>
      <p className="music-glossary-count" role="status">{results.length ? t("count", { count: results.length }) : t("empty")}</p>
      {sort === "alphabetical" ? <GlossaryList entries={results} /> : glossaryCategories.map(category => {
        const group = results.filter(entry => entry.category === category);
        if (!group.length) return null;

        const headingId = `music-glossary-${category}`;
        return <section className="music-glossary-group" key={category} aria-labelledby={headingId}>
          <h2 id={headingId}>{t(`categories.${category}`)}</h2>
          <GlossaryList entries={group} grouped />
        </section>;
      })}
    </main>
  </div>;
}
