import { Check, Music2, RotateCw } from 'lucide-react';
import { useId, useState, useSyncExternalStore } from 'react';
import { Button, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { useLocation, useParams } from 'react-router-dom';
import { useMessages } from '../../i18n';
import { TaskHeader } from '../components/task-header';
import { Menu } from '../navigation/overlays';
import { middleC, whiteKeys } from './keyboard-range';
import { pianoSounds } from './piano-audio';
import { PianoKeyboard } from './piano-keyboard';
import { PianoOverview } from './piano-overview';
import { usePianoVoices, type PianoRow } from './use-piano-voices';
import './piano.css';

const layoutOptions = ['single', 'double', 'duet'] as const;
type Layout = typeof layoutOptions[number];

function KeyboardIconRow({ transform }: { transform: string }) {
  return <g transform={transform}>
    <rect x="1.5" width="21" height="9" rx="1" fill="#eef1ef" />
    <path d="M5.7 0v9m4.2-9v9m4.2-9v9m4.2-9v9" stroke="#626664" strokeWidth=".7" />
    <path d="M5.7 0v5.3m4.2-5.3v5.3m8.4-5.3v5.3" stroke="#202321" strokeWidth="2.2" />
  </g>;
}

function LayoutIcon({ layout }: { layout: Layout }) {
  return <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" data-piano-icon={layout}>
    <KeyboardIconRow transform={
      layout === 'single' ? 'translate(0 7)' : layout === 'duet' ? 'translate(24 10) rotate(180)' : 'translate(0 1)'
    } />
    {layout !== 'single' && <KeyboardIconRow transform="translate(0 14)" />}
  </svg>;
}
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
  const layoutDescription = useId();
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
        <MenuTrigger>
          <Button className="piano-layout-trigger" aria-label={t('piano.layout')} aria-describedby={layoutDescription}>
            <LayoutIcon layout={layout} />
            <span className="visually-hidden" id={layoutDescription}>{t(`piano.${layout}`)}</span>
          </Button>
          <Popover className="piano-layout-menu" placement="bottom end" offset={6}>
            <Menu aria-label={t('piano.layout')} selectionMode="single" disallowEmptySelection selectedKeys={[layout]}
              onAction={option => {
                if ((option === 'single' || option === 'double' || option === 'duet') && option !== layout) {
                  voices.reset();
                  setLayout(option);
                }
              }}>
              {layoutOptions.map(option => {
                const label = t(`piano.${option}`);
                return <MenuItem key={option} id={option} textValue={label} className="piano-layout-option">
                  <LayoutIcon layout={option} /><span>{label}</span>
                  {option === layout && <Check size={16} aria-hidden="true" />}
                </MenuItem>;
              })}
            </Menu>
          </Popover>
        </MenuTrigger>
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
