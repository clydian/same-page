import { useMemo } from "react";
import { useMessages } from "../../i18n";
import { glossaryEntries, normalizeGlossaryText, searchGlossary } from "./glossary-entries";

export function useGlossarySearch(query: string) {
  const t = useMessages("glossary");
  const entries = useMemo(() => glossaryEntries.map(entry => {
    const description = t(`terms.${entry.id}`);
    return { ...entry, description, searchableDescription: normalizeGlossaryText(description) };
  }), [t]);
  return useMemo(() => searchGlossary(entries, query), [entries, query]);
}
