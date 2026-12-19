import { ChevronDown, Music2 } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMessages } from '../../i18n';
import { pieceGroups, type PublishedQuestion, type SingingManifest } from '../../shared/sight-singing';
import { buildMelody } from './melody';
import type { PublishedQuestionScope } from './published-question-cache';
import { useMelodySource } from './use-melody-source';

export function PieceCatalog({ questions, render }: { questions: PublishedQuestion[]; render: (items: PublishedQuestion[]) => ReactNode }) {
  const t = useMessages('practice');
  const groups = pieceGroups(questions);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  return groups.map(({ id, name, items }) => {
    const open = expanded[id] ?? groups.length === 1;
    return <section key={id} className="singing-piece">
      <h2><button type="button" aria-expanded={open} onClick={() => setExpanded({ ...expanded, [id]: !open })}>
        <Music2 size={19} aria-hidden="true" />{name || t('sight.unfiled')}
        <small>{t('sight.exerciseCount', { count: items.length })}</small>
        <ChevronDown size={18} aria-hidden="true" />
      </button></h2>
      {open && render([...items].sort((a, b) => a.first - b.first || a.last - b.last))}
    </section>;
  });
}

// Match whole track names only. A desk such as "Soprano II" must stay distinct.
const standardParts = [
  { tag: 'S', name: 'Soprano', aliases: ['sop', 'sopr', '女高', '女高音'] },
  { tag: 'A', name: 'Alto', aliases: ['alt', '女低', '女低音'] },
  { tag: 'T', name: 'Tenor', aliases: ['ten', '男高', '男高音'] },
  { tag: 'B', name: 'Bass', aliases: ['男低', '男低音'] },
];

export function PartTag({ label, showName = false }: { label: string; showName?: boolean }) {
  const key = label.trim().toLowerCase().replace(/\.$/, '');
  const part = standardParts.find(({ tag, name, aliases }) =>
    key === tag.toLowerCase() || key === name.toLowerCase() || aliases.includes(key));
  if (!part) return <span className="singing-tag">{label}</span>;
  const fullName = key === part.tag.toLowerCase() ? part.name : label;
  return <>
    <span className="singing-tag" aria-hidden="true" title={part.name}>{part.tag}</span>
    {showName ? fullName : <span className="visually-hidden">{part.name}</span>}
  </>;
}

function PartSummary({ parts }: { parts: SingingManifest['parts'] }) {
  const t = useMessages('practice');
  return <span className="singing-tags">{parts.map(({ track, name }) =>
    <PartTag key={track} label={name.trim() || t('sight.part', { number: track + 1 })} />)}</span>;
}

export type SummaryAccess = { scope: PublishedQuestionScope; canReadCloud: boolean; onMemberDenied?: () => void };

function LegacySummary({ question, access }: { question: PublishedQuestion; access: SummaryAccess }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(anchor.current!);
    return () => observer.disconnect();
  }, []);
  const { document } = useMelodySource(visible ? { kind: 'cloud', scope: access.scope, question, preview: true } : null,
    access.canReadCloud, { onMemberDenied: () => access.onMemberDenied?.(), onCopySaved() {}, onQuestionMissing() {}, onUploadUnavailable() {} });
  const parts = new Map<number, SingingManifest['parts'][number]>();
  if (document) for (const voice of document.singingVoices) {
    if (parts.has(voice.track) || typeof buildMelody(document, voice, question.first, question.last, question) === 'string') continue;
    parts.set(voice.track, { track: voice.track, name: voice.name, voices: [] });
  }
  return <span ref={anchor}><PartSummary parts={[...parts.values()]} /></span>;
}

export function QuestionSummary({ question, access }: { question: PublishedQuestion; access: SummaryAccess }) {
  return question.singing ? <PartSummary parts={question.singing.parts} />
    : <LegacySummary question={question} access={access} />;
}
