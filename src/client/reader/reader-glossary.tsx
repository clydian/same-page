import { useState } from "react";
import { useMessages } from "../../i18n";
import { useGlossarySearch } from "../music-glossary/use-glossary-search";

export default function ReaderGlossary() {
  const t = useMessages("glossary");
  const [query, setQuery] = useState("");
  const results = useGlossarySearch(query);
  return <div className="reader-glossary">
    <input type="search" aria-label={t("search")} placeholder={t("search")} autoComplete="off" spellCheck={false}
      value={query} onChange={event => setQuery(event.target.value)} />
    <dl key={query} aria-label={t("results")}>
      {results.map(entry => <div key={entry.id}>
        <dt lang={entry.language}>{entry.term}</dt>
        <dd>{entry.description}</dd>
      </div>)}
    </dl>
    {!results.length && <p role="status">{t("empty")}</p>}
  </div>;
}
