import { Check, ChevronDown, Folder, Pencil, RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMessages } from '../../i18n';
import { PART_TAG_MAX_LENGTH, pieceGroups, type PublishedQuestion, type SingingManifest } from '../../shared/sight-singing';
import { buildMelody } from './melody';
import type { PublishedQuestionScope } from './published-question-cache';
import { useMelodySource } from './use-melody-source';

const covers = [
  ['#d9e8d7', '#e79654', '#92bdac', '#448477', '#154e50'],
  ['#f8debf', '#f9fbdb', '#e89c74', '#ad6060', '#643f51'],
  ['#dbe6f4', '#fff0b1', '#a2b9db', '#617aaa', '#313d67'],
  ['#ebe1f3', '#de9382', '#baaccb', '#77648f', '#483657'],
];

function PieceCover({ name }: { name: string }) {
  if (!name) return <span className="singing-cover"><Folder size={24} aria-hidden="true" /></span>;
  const index = Array.from(name).reduce((sum, char) => sum + char.charCodeAt(0), 0) % covers.length;
  const [sky, sun, far, middle, near] = covers[index];
  return <svg className="singing-cover" aria-hidden="true" viewBox="0 0 64 64">
    <rect width="64" height="64" fill={sky} />
    <circle cx={index % 2 ? 19 : 45} cy="18" r="9" fill={sun} />
    <path d="M0 32 Q16 17 34 30 T64 25 V64 H0Z" fill={far} />
    <path d="M0 48 C24 46 39 20 64 36 V64 H0Z" fill={middle} />
    <path d="M0 35 C23 34 43 59 64 39 V64 H0Z" fill={near} />
    {[0, 3, 6, 9, 12].map(y => <path key={y} transform={`translate(0 ${y})`}
      d="M0 44 C30 60 47 31 64 30" fill="none" stroke="#fffbea" strokeOpacity=".78" strokeWidth=".75" />)}
  </svg>;
}

export function PieceCatalog({ questions, render }: { questions: PublishedQuestion[]; render: (items: PublishedQuestion[]) => ReactNode }) {
  const t = useMessages('practice');
  const groups = pieceGroups(questions);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  return groups.map(({ id, name, items }) => {
    const open = expanded[id] ?? groups.length === 1;
    return <section key={id} className="singing-piece">
      <h2><button type="button" aria-expanded={open} onClick={() => setExpanded({ ...expanded, [id]: !open })}>
        <PieceCover name={name} />
        <span>{name || t('sight.unfiled')}</span>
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

function partIdentity(label: string) {
  const key = label.trim().toLowerCase().replace(/\.$/, '');
  const part = standardParts.find(({ tag, name, aliases }) =>
    key === tag.toLowerCase() || key === name.toLowerCase() || aliases.includes(key));
  return { defaultTag: part?.tag ?? label, name: part?.name ?? label,
    display: part && key === part.tag.toLowerCase() ? part.name : label };
}

export function PartRow({ label, checked, tag, onToggle, onTag }: {
  label: string; checked: boolean; tag: string; onToggle: (checked: boolean) => void; onTag: (value: string) => void;
}) {
  const t = useMessages('practice');
  const { defaultTag, display } = partIdentity(label);
  const [original, setOriginal] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const finish = (next: string, focus = true) => {
    onTag(next.trim());
    setOriginal(undefined);
    if (focus) requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  };
  const editLabel = t('sight.editTag', { name: display });
  return <div className="singing-part-row" data-checked={checked}>
    <label><input type="checkbox" checked={checked} onChange={event => onToggle(event.target.checked)} />
      <span>{display}</span></label>
    {checked && (original === undefined
      ? <button type="button" className="singing-tag-trigger" ref={trigger} onClick={() => setOriginal(tag)}
          aria-label={editLabel + ' · ' + (tag || defaultTag)} title={editLabel}>
          <span className="singing-tag">{tag || defaultTag}</span><Pencil size={15} aria-hidden="true" />
        </button>
      : <div className="singing-tag-input" onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) finish(tag, false);
        }}>
          <input aria-label={editLabel} ref={focusTag} value={tag} placeholder={defaultTag}
            maxLength={PART_TAG_MAX_LENGTH} autoComplete="off" enterKeyHint="done"
            onChange={event => onTag(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Enter' || event.key === 'Escape') {
                event.preventDefault();
                finish(event.key === 'Escape' ? original : tag);
              }
            }} />
          <button type="button" aria-label={t('sight.resetTag', { tag: defaultTag })} title={t('sight.resetTag', { tag: defaultTag })}
            onMouseDown={event => event.preventDefault()} onClick={() => finish('')}><RotateCcw size={16} aria-hidden="true" /></button>
          <button type="button" aria-label={t('sight.applyTag')} onMouseDown={event => event.preventDefault()}
            onClick={() => finish(tag)}><Check size={18} aria-hidden="true" /></button>
        </div>)}
  </div>;
}

function focusTag(input: HTMLInputElement | null) {
  input?.focus();
  input?.select();
}

function PartSummary({ parts }: { parts: SingingManifest['parts'] }) {
  const t = useMessages('practice');
  return <span className="singing-tags">{parts.map(({ track, name, tag }) => {
    const identity = partIdentity(name.trim() || t('sight.part', { number: track + 1 }));
    const text = tag || identity.defaultTag;
    return <span className="singing-tag" key={track} title={identity.name}>
      <span aria-hidden="true">{text}</span>
      <span className="visually-hidden">{tag && tag !== identity.name ? tag + ' · ' : ''}{identity.name}</span>
    </span>;
  })}</span>;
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
