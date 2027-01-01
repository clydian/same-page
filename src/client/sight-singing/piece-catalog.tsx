import { Check, ChevronRight, MoreHorizontal, Music, Pencil, RotateCcw } from 'lucide-react';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Button, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { Menu } from '../navigation/overlays';
import { buildRhythmTimeline } from '../rhythm-practice/timeline';
import { useMessages } from '../../i18n';
import { PART_TAG_MAX_LENGTH, pieceGroups, type PublishedQuestion, type SingingManifest } from '../../shared/sight-singing';
import { buildMelody, type MelodyScore } from './melody';
import type { PublishedQuestionScope } from './published-question-cache';
import { useMelodySource } from './use-melody-source';

type PartLabels = Pick<SingingManifest['parts'][number], 'track' | 'name' | 'tag'>[];
const maxSummaries = 64;
const SummaryCache = createContext<RefObject<Map<string, PartLabels>> | null>(null);

type Rename = (anchor: PublishedQuestion, name: string) => Promise<boolean>;

function PieceMenu({ anchor, name, rename }: { anchor: PublishedQuestion; name: string; rename: Rename }) {
  const t = useMessages('practice');
  const [draft, setDraft] = useState<{ anchor: PublishedQuestion; name: string }>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const label = t('sight.renamePiece');
  const submit = async () => {
    if (!draft || busy || !draft.name.trim()) return;
    setBusy(true);
    const ok = await rename(draft.anchor, draft.name.trim()).catch(() => false);
    setBusy(false);
    setFailed(!ok);
    if (ok) setDraft(undefined);
  };
  if (draft) return <form className="piece-rename" onSubmit={event => { event.preventDefault(); void submit(); }}>
    <input aria-label={t('sight.pieceName')} value={draft.name} maxLength={80} required disabled={busy}
      ref={focusTag} onChange={event => setDraft({ ...draft, name: event.target.value })}
      onKeyDown={event => { if (event.key === 'Escape' && !busy) setDraft(undefined); }} />
    <button type="submit" className="primary-button" disabled={busy || !draft.name.trim()}>{label}</button>
    <button type="button" className="text-button" disabled={busy} onClick={() => setDraft(undefined)}>{t('cancel')}</button>
    {failed && <small role="alert">{t('sight.changed')}</small>}
  </form>;
  return <MenuTrigger>
    <Button className="icon-button" aria-label={label + ' · ' + name}><MoreHorizontal size={20} /></Button>
    <Popover className="file-menu-popover" placement="bottom end">
      <Menu aria-label={label} onAction={() => { setFailed(false); setDraft({ anchor, name }); }}>
        <MenuItem id="rename"><Pencil size={16} />{label}</MenuItem>
      </Menu>
    </Popover>
  </MenuTrigger>;
}

export function PieceCatalog({ questions, recentPiece, render, rename }: {
  rename?: Rename;
  questions: PublishedQuestion[]; recentPiece: string | null; render: (items: PublishedQuestion[]) => ReactNode;
}) {
  const t = useMessages('practice');
  const groups = pieceGroups(questions);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  // Scoped to this catalog mount, including when a piece is collapsed and reopened.
  const summaries = useRef(new Map<string, PartLabels>());
  return <SummaryCache value={summaries}>{groups.map(({ id, name, items }) => {
    const open = expanded[id] ?? (groups.length === 1 || id === recentPiece);
    return <section key={id} className="singing-piece">
      <div className="piece-heading"><h2><button type="button" aria-expanded={open} onClick={() => setExpanded({ ...expanded, [id]: !open })}>
        <Music className="piece-icon" size={20} aria-hidden="true" />
        <span>{name || t('sight.unfiled')}</span>
        <ChevronRight className="piece-chevron" size={17} aria-hidden="true" />
        <small>{t('sight.exerciseCount', { count: items.length })}</small>
      </button></h2>
        {id && id !== 'basics' && rename && <PieceMenu anchor={items[0]} name={name} rename={rename} />}
      </div>
      {open && render([...items].sort((a, b) => a.first - b.first || a.last - b.last))}
    </section>;
  })}</SummaryCache>;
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
              if (event.nativeEvent.isComposing || (event.key === "Enter" && event.nativeEvent.keyCode === 229)) return;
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

function PartSummary({ parts }: { parts: PartLabels }) {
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
  const summaries = useContext(SummaryCache);
  const key = `${question.id}:${question.version}`;
  const [visible, setVisible] = useState<{ parts?: PartLabels }>();
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      setVisible(entry.isIntersecting ? { parts: summaries?.current.get(key) } : undefined);
    });
    observer.observe(anchor.current!);
    return () => observer.disconnect();
  }, [key, summaries]);

  const preview = (document: MelodyScore) => {
    const tracks = new Map<number, PartLabels[number]>();
    const rhythm = question.exerciseType === 'rhythm';
    for (const voice of rhythm ? document.rhythmVoices : document.singingVoices) {
      if (tracks.has(voice.track) || typeof (rhythm ? buildRhythmTimeline : buildMelody)(document, voice, question.first, question.last, question) === 'string') continue;
      tracks.set(voice.track, { track: voice.track, name: voice.name });
    }
    const parts = [...tracks.values()];
    const cache = summaries?.current;
    if (cache) {
      cache.set(key, parts);
      if (cache.size > maxSummaries) cache.delete(cache.keys().next().value!);
    }
    setVisible({ parts });
  };
  useMelodySource(visible && !visible.parts ? { kind: 'cloud', scope: access.scope, question, preview } : null,
    access.canReadCloud, { onMemberDenied: () => access.onMemberDenied?.(), onCopySaved() {}, onQuestionMissing() {}, onUploadUnavailable() {} });
  return <span ref={anchor}><PartSummary parts={visible?.parts ?? []} /></span>;
}

export function QuestionSummary({ question, access }: { question: PublishedQuestion; access: SummaryAccess }) {
  return question.singing ? <PartSummary parts={question.singing.parts} />
    : <LegacySummary key={question.version} question={question} access={access} />;
}
