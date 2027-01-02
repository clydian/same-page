import { Check, Music2, Settings } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Button, DialogTrigger, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { useLocation, useParams } from 'react-router-dom';
import { useMessages } from '../../i18n';
import { TaskHeader } from '../components/task-header';
import { Dialog, Menu } from '../navigation/overlays';
import { middleC, octaveWidth, whiteKeys } from './keyboard-range';
import { pianoSounds } from './piano-audio';
import { PianoKeyboard } from './piano-keyboard';
import { PianoOverview } from './piano-overview';
import { usePianoVoices, type PianoRow } from './use-piano-voices';
import './piano.css';

const layoutOptions = ['single', 'double', 'duet'] as const;
type Layout = typeof layoutOptions[number];
const minWhiteKeys = octaveWidth;
const maxWhiteKeys = 3 * octaveWidth;
const countPreference = 'same-page:piano:white-keys';

function readKeyCount() {
  try {
    const saved = Number(localStorage.getItem(countPreference));
    if (Number.isInteger(saved) && saved >= minWhiteKeys && saved <= maxWhiteKeys) return saved;
  } catch { /* The piano also works without storage. */ }
  return undefined;
}

function KeyboardIconRow({ transform }: { transform: string }) {
  return <g transform={transform}>
    <rect x="1.5" width="21" height="9" rx="1" fill="#eef1ef" />
    <path d="M5.7 0v9m4.2-9v9m4.2-9v9m4.2-9v9" stroke="#626664" strokeWidth=".7" />
    <path d="M5.7 0v5.3m4.2-5.3v5.3m8.4-5.3v5.3" stroke="#202321" strokeWidth="2.2" />
  </g>;
}

function LayoutIcon({ layout }: { layout: Layout }) {
  return <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
    <KeyboardIconRow transform={
      layout === 'single' ? 'translate(0 7)' : layout === 'duet' ? 'translate(24 10) rotate(180)' : 'translate(0 1)'
    } />
    {layout !== 'single' && <KeyboardIconRow transform="translate(0 14)" />}
  </svg>;
}

function pianoFrame(width: number, height: number) {
  const length = Math.max(width, height);
  const turned = height > width;
  return {
    autoWidth: length >= 820 ? 15 : length >= 650 ? 12 : 8,
    // Keep the portal's previous coordinates from widening the page during rotation.
    panel: {
      style: { position: 'fixed' }, offset: 6,
      placement: turned ? 'left bottom' : 'bottom end', 'data-turned': turned || undefined,
    },
  } as const;
}

export default function PianoPage() {
  const viewport = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState(() => pianoFrame(window.innerWidth, window.innerHeight));
  useLayoutEffect(() => {
    // Measure the usable area inside the physical safe insets.
    const observer = new ResizeObserver(([{ contentRect }]) => {
      setFrame(pianoFrame(contentRect.width, contentRect.height));
    });
    observer.observe(viewport.current!);
    return () => observer.disconnect();
  }, []);
  return <div className="app-page piano-page" ref={viewport} data-no-native-selection>
    <PianoSurface {...frame} />
  </div>;
}

function defaultLayout(): Layout {
  const ipad = /iPad/.test(navigator.userAgent) || navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  return ipad ? 'double' : 'single';
}

function PianoSurface({ autoWidth, panel }: ReturnType<typeof pianoFrame>) {
  const t = useMessages('practice');
  const { choirId } = useParams();
  const { search } = useLocation();
  const layoutDescription = useId();
  const keyCountLabel = useId();
  const [layout, setLayout] = useState(defaultLayout);
  const [centers, setCenters] = useState<Partial<Record<PianoRow, number>>>({});
  const [keyCount, setKeyCount] = useState(readKeyCount);
  const width = keyCount ?? autoWidth;
  const voices = usePianoVoices();
  const single = layout === 'single';
  const rows: readonly PianoRow[] = single ? ['lower'] : ['upper', 'lower'];
  const halfWidth = Math.floor((width - 1) / 2);
  const defaultLowerCenter = single ? middleC : Math.min(middleC, whiteKeys.length - 2 * width + halfWidth);

  function changeKeyCount(next: number | undefined) {
    if ((next ?? autoWidth) !== width) voices.reset();
    setKeyCount(next);
    try {
      if (next === undefined) localStorage.removeItem(countPreference);
      else localStorage.setItem(countPreference, String(next));
    } catch { /* Keep the choice for this session. */ }
  }

  return <div className="piano-surface">
    <TaskHeader title={<span className="visually-hidden">{t('piano.title')}</span>}
      backTo={`${choirId ? `/choirs/${choirId}` : ''}/tools${search}`}
      actions={<div className="piano-actions">
        <MenuTrigger>
          <Button className="piano-panel-trigger" aria-label={t('piano.layout')} aria-describedby={layoutDescription}>
            <LayoutIcon layout={layout} />
            <span className="visually-hidden" id={layoutDescription}>{t(`piano.${layout}`)}</span>
          </Button>
          <Popover className="piano-popover piano-layout-menu" {...panel}>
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
        <DialogTrigger>
          <Button className="piano-panel-trigger" aria-label={t('piano.settings')}>
            <Settings size={20} aria-hidden="true" />
          </Button>
          <Popover className="piano-popover" {...panel}>
            <Dialog aria-label={t('piano.settings')} className="piano-key-count">
              <div className="piano-key-count-label">
                <label htmlFor={keyCountLabel}>{t('piano.visibleWhiteKeys')}</label>
                <span aria-hidden="true">{width}</span>
              </div>
              <input id={keyCountLabel} type="range" min={minWhiteKeys} max={maxWhiteKeys}
                value={width} onChange={event => changeKeyCount(event.target.valueAsNumber)} />
              <Button className="piano-key-count-auto" aria-pressed={keyCount === undefined}
                onPress={() => changeKeyCount(keyCount === undefined ? width : undefined)}>
                {keyCount === undefined && <Check size={15} aria-hidden="true" />}
                {t('piano.automatic')}
              </Button>
            </Dialog>
          </Popover>
        </DialogTrigger>
      </div>} />
    <main className="piano-main">
      <div className="piano-keyboards">
        {voices.audioError && <p className="piano-audio-status" role="alert">{t('piano.audioError')}</p>}
        {voices.loading && <p className="piano-audio-status" role="status">{t('piano.loading')}</p>}
        {rows.map(row => {
          const center = centers[row] ?? defaultLowerCenter + (row === 'upper' ? width : 0);
          const start = Math.max(0, Math.min(whiteKeys.length - width, center - halfWidth));
          const flipped = layout === 'duet' && row === 'upper';
          return <div className="piano-player-row" key={row} data-flipped={flipped || undefined}>
            <PianoOverview start={start} width={width} row={row} single={single} onChange={next => {
              if (next === start) return;
              voices.reset(row);
              setCenters(previous => ({ ...previous, [row]: next + halfWidth }));
            }} />
            <PianoKeyboard start={start} width={width} row={row} single={single} voices={voices} />
          </div>;
        })}
      </div>
    </main>
  </div>;
}
