import { createLucideIcon, Music2, Piano, RotateCw } from 'lucide-react';
import { useState, useSyncExternalStore } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { useMessages } from '../../i18n';
import { TaskHeader } from '../components/task-header';
import { middleC, whiteKeys } from './keyboard-range';
import { pianoSounds } from './piano-audio';
import { PianoKeyboard } from './piano-keyboard';
import { PianoOverview } from './piano-overview';
import { usePianoVoices, type PianoRow } from './use-piano-voices';
import './piano.css';

const DoubleKeyboard = createLucideIcon('double-keyboard', [
  ['rect', { x: 2.5, y: 3, width: 19, height: 7.5, rx: 1.25, key: 'upper' }],
  ['rect', { x: 2.5, y: 13.5, width: 19, height: 7.5, rx: 1.25, key: 'lower' }],
  ['path', { d: 'M7 4v3.7m3.5-3.7v3.7M16.5 4v3.7M7 14.5v3.7m3.5-3.7v3.7m6-3.7v3.7', strokeWidth: 2.35, strokeLinecap: 'butt', key: 'black-keys' }],
  ['path', { d: 'M7 7.7v1.8m3.5-1.8v1.8m6-1.8v1.8M7 18.2V20m3.5-1.8V20m6-1.8V20', strokeWidth: .9, strokeLinecap: 'butt', key: 'white-keys' }],
]);
const OpposingKeyboards = createLucideIcon('opposing-keyboards', [
  ['path', { d: 'M3 3h18v5H3zM3 16h18v5H3zM8 8V5m8 3V5m-8 11v3m8-3v3', key: 'keys' }],
  ['path', { d: 'm7 13 2-2 2 2m2-2 2 2 2-2', key: 'orientation' }],
]);
const layouts = { single: Piano, double: DoubleKeyboard, duet: OpposingKeyboards };
type Layout = keyof typeof layouts;
const layoutOptions = Object.keys(layouts) as Layout[];
const queries = ['(orientation: landscape)', '(min-width: 650px)', '(min-width: 820px)'];
const matchSize = () => queries.map(query => matchMedia(query));

function watchWidth(update: () => void) {
  const media = matchSize();
  media.forEach(query => query.addEventListener('change', update));
  return () => media.forEach(query => query.removeEventListener('change', update));
}

function visibleWhiteKeys() {
  const [landscape, medium, wide] = matchSize();
  if (!landscape.matches) return 0;
  return wide.matches ? 15 : medium.matches ? 12 : 8;
}

function defaultLayout(): Layout {
  const ipad = /iPad/.test(navigator.userAgent) || navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  return ipad ? 'double' : 'single';
}

export default function PianoPage() {
  const t = useMessages('practice');
  const { choirId } = useParams();
  const { search } = useLocation();
  const [layout, setLayout] = useState(defaultLayout);
  const [ranges, setRanges] = useState<Partial<Record<PianoRow, number>>>({});
  const width = useSyncExternalStore(watchWidth, visibleWhiteKeys, () => 0);
  const voices = usePianoVoices();
  const single = layout === 'single';
  const rows: readonly PianoRow[] = single ? ['lower'] : ['upper', 'lower'];
  const defaultLower = middleC - Math.floor((width - 1) / 2);

  return <div className="app-page piano-page" data-layout={layout} data-no-native-selection>
    <TaskHeader title={<span className="visually-hidden">{t('piano.title')}</span>}
      backTo={`${choirId ? `/choirs/${choirId}` : ''}/tools${search}`}
      actions={width > 0 && <div className="piano-actions">
        <div className="piano-layouts" role="group" aria-label={t('piano.layout')}>
          {layoutOptions.map(option => {
            const Icon = layouts[option];
            const label = t(`piano.${option}`);
            return <button type="button" key={option} aria-label={label} title={label} aria-pressed={layout === option}
              onClick={() => { if (option !== layout) { voices.reset(); setLayout(option); } }}
            ><Icon size={21} aria-hidden="true" /></button>;
          })}
        </div>
        <label className="piano-sounds" title={t('piano.sound')}>
          <Music2 size={19} aria-hidden="true" />
          <select aria-label={t('piano.sound')} value={voices.program} onChange={event => voices.selectProgram(Number(event.target.value))}>
            {pianoSounds.map(sound => <option key={sound.program} value={sound.program}>{t(`piano.sounds.${sound.label}`)}</option>)}
          </select>
        </label>
      </div>} />
    <main className="piano-main">
      {width === 0 ? <div className="piano-rotate">
        <RotateCw size={28} aria-hidden="true" />
        <p>{t('piano.rotate')}</p>
      </div> : <div className="piano-keyboards">
        {voices.audioError && <p className="piano-audio-status" role="alert">{t('piano.audioError')}</p>}
        {voices.loading && <p className="piano-audio-status" role="status">{t('piano.loading')}</p>}
        {rows.map(row => {
          const start = Math.min(whiteKeys.length - width, ranges[row] ?? defaultLower + (row === 'upper' ? width : 0));
          const flipped = layout === 'duet' && row === 'upper';
          return <div className="piano-player-row" key={row} data-row={row} data-flipped={flipped || undefined}>
            <PianoOverview start={start} width={width} row={row} single={single} flipped={flipped} onChange={next => {
              if (next === start) return;
              voices.reset(row);
              setRanges(previous => ({ ...previous, [row]: next }));
            }} />
            <PianoKeyboard start={start} width={width} row={row} single={single} voices={voices} />
          </div>;
        })}
      </div>}
    </main>
  </div>;
}
