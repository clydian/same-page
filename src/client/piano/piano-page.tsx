import { useState, useSyncExternalStore } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { useMessages } from '../../i18n';
import { TaskHeader } from '../components/task-header';
import { middleC, whiteKeys } from './keyboard-range';
import { PianoKeyboard } from './piano-keyboard';
import { PianoOverview } from './piano-overview';
import { usePianoVoices } from './use-piano-voices';
import './piano.css';

const layouts = ['single', 'double', 'duet'] as const;
const wide = () => matchMedia('(min-width: 650px)');
function watchWidth(update: () => void) {
  const query = wide();
  query.addEventListener('change', update);
  return () => query.removeEventListener('change', update);
}

export default function PianoPage() {
  const t = useMessages('practice');
  const { choirId } = useParams();
  const { search } = useLocation();
  const [layout, setLayout] = useState<typeof layouts[number]>('single');
  const [center, setCenter] = useState(middleC);
  const width = useSyncExternalStore(watchWidth, () => wide().matches, () => false) ? 15 : 8;
  const voices = usePianoVoices();
  const twoRows = layout !== 'single';
  const start = Math.max(0, Math.min(whiteKeys.length - width * (twoRows ? 2 : 1), center - Math.floor((width - 1) / 2)));
  const bands = twoRows ? [{ row: 'upper', start: start + width }, { row: 'lower', start }] as const
    : [{ row: 'lower', start }] as const;

  return <div className="app-page piano-page" data-layout={layout} data-no-native-selection>
    <TaskHeader title={t('piano.title')} backTo={`${choirId ? `/choirs/${choirId}` : ''}/tools${search}`} />
    <main className="piano-main">
      <div className="piano-controls">
        <PianoOverview start={start} width={width} bands={bands} onChange={next => {
          if (next === start) return;
          voices.reset();
          setCenter(next + Math.floor((width - 1) / 2));
        }} />
        <div className="piano-layouts" role="group" aria-label={t('piano.layout')}>
          {layouts.map(option => <button type="button" key={option} aria-pressed={layout === option}
            onClick={() => { if (option !== layout) { voices.reset(); setLayout(option); } }}
          >{t(`piano.${option}`)}</button>)}
        </div>
      </div>
      <div className="piano-keyboards">
        {voices.audioError && <p className="piano-audio-status" role="alert">{t('piano.audioError')}</p>}
        {voices.loading && <p className="piano-audio-status" role="status">{t('piano.loading')}</p>}
        {bands.map(band => <PianoKeyboard key={band.row} start={band.start} row={twoRows ? band.row : 'single'} width={width} voices={voices} />)}
      </div>
    </main>
  </div>;
}
