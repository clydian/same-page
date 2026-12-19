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

function PartSummary({ question, singing }: { question: PublishedQuestion; singing?: SingingManifest }) {
  const t = useMessages('practice');
  const measure = (visit: SingingManifest['start'] | undefined, index: number, beat?: number) => {
    const label = visit?.visit ? t('sight.measureVisit', { measure: visit.number, visit: visit.visit })
      : t('sight.measureNumber', { measure: visit?.number ?? index + 1 });
    return beat ? label + ' · ' + t('sight.beatNumber', { beat }) : label;
  };
  const start = measure(singing?.start, question.first, question.firstBeat);
  const end = measure(singing?.end, question.last, question.lastBeat);
  return <>
    <small>{start === end ? start : t('measureRange', { start, end })}</small>
    <span className="singing-tags">{singing?.parts.map(({ track, name }) => {
      const label = name.trim() || t('sight.part', { number: track + 1 });
      const standard = ['Soprano', 'Alto', 'Tenor', 'Bass'].find(part => [part.toLowerCase(), part[0].toLowerCase()].includes(label.toLowerCase()));
      return <span key={track} title={standard ?? label}>{standard
        ? <><span aria-hidden="true">{standard[0]}</span><span className="visually-hidden">{standard}</span></> : label}</span>;
    })}</span>
  </>;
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
  return <span ref={anchor}><PartSummary question={question} singing={document ? {
    start: document.visits[question.first], end: document.visits[question.last], parts: [...parts.values()], restricted: false,
  } : undefined} /></span>;
}

export function QuestionSummary({ question, access }: { question: PublishedQuestion; access: SummaryAccess }) {
  return question.singing ? <PartSummary question={question} singing={question.singing} />
    : <LegacySummary question={question} access={access} />;
}
