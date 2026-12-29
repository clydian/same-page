import { Settings, SlidersHorizontal } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useMessages } from '../../i18n';
import { TaskHeader } from '../components/task-header';
import { createPracticeCue } from './challenge-audio';
import { ChallengePracticeSettings, SingingReviewVolumes } from './challenge-practice-settings';
import { ChallengeRun } from './challenge-run';
import { useSingingBacking } from './use-singing-backing';
import { ChallengePartControl } from './challenge-setup-controls';
import { buildMelody, loadMelodyScore } from './melody';
import { PracticePanel } from './practice-panel';
import { exerciseXml, publicExercises } from './public-exercises';
import { groupSingingParts } from './singing-part';
import { useChallengeMix } from './use-challenge-mix';
import './sight-singing.css';
import './sight-singing-workspace.css';

export default function PublicPractice() {
  const t = useMessages('practice');
  const entry = useMessages('entry');
  const [exercise, setExercise] = useState<typeof publicExercises[number]>(publicExercises[0]);
  const [practiceCue] = useState(createPracticeCue);
  const [mix, setMix] = useChallengeMix('public-exercises');
  const [pitchTraceEnabled, setPitchTraceEnabled] = useState(false);
  const [showSolfege, setShowSolfege] = useState(false);
  const [panel, setPanel] = useState<'settings' | 'mixer' | null>(null);
  const [audioBusy, setAudioBusy] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const [reviewTools, setReviewTools] = useState<HTMLDivElement | null>(null);
  const { document, parts } = useMemo(() => {
    const document = loadMelodyScore(exerciseXml(exercise.bars));
    const parts = groupSingingParts(document.singingVoices.flatMap(voice => {
      const melody = buildMelody(document, voice, 0, document.visits.length - 1);
      return typeof melody === 'string' ? [] : [{ voice, melody }];
    }), voice => voice.name);
    return { document, parts };
  }, [exercise]);

  const playback = useSingingBacking(document, parts[0]);
  return <div className="app-page challenge-workspace" data-practice>
    <TaskHeader title={t('sightPractice')} subtitle={entry('home.publicLocal')} backTo="/" actions={
      <div className="challenge-header-actions">
        <div className="practice-review-mixer">
          <PracticePanel title={t('sight.mixer')} compact icon={<SlidersHorizontal size={19} aria-hidden="true" />}
            isOpen={panel === 'mixer'} onOpenChange={open => setPanel(open ? 'mixer' : null)}>
            <div className="practice-mixer"><SingingReviewVolumes mix={mix} setMix={setMix} /></div>
          </PracticePanel>
        </div>
        <PracticePanel title={t('settings')} compact icon={<Settings size={20} aria-hidden="true" />}
          isOpen={panel === 'settings'} onOpenChange={open => setPanel(open ? 'settings' : null)}>
          <div ref={setReviewTools} className="practice-review-tools" />
          <ChallengePracticeSettings hasBacking={!!playback && !playback.unavailable} {...{ pitchTraceEnabled, setPitchTraceEnabled, showSolfege, setShowSolfege,
            mix, setMix, audioBusy, measuring }} onMeasure={setMeasuring} />
        </PracticePanel>
      </div>
    } />
    <main className="page-shell challenge-page">
      {parts[0] ? <ChallengeRun key={exercise.id} {...{ playback, practiceCue, document, parts, pitchTraceEnabled,
        showSolfege, mix, reviewTools, measuring }} selected={parts[0]} questionVersion={1}
        selectPart={() => {}} panelOpen={panel !== null} onAudioBusy={setAudioBusy} onMeasure={setMeasuring}
        onScored={async () => undefined}
        exerciseControl={<ChallengePartControl label={t('sightPractice')} value={exercise.id}
          options={publicExercises.map(({ id, title }) => ({ id, label: entry(`home.${title}`) }))}
          onChange={id => setExercise(publicExercises.find(item => item.id === id) ?? publicExercises[0])} />}
      /> : <p role="alert">{t('sight.noMelody')}</p>}
    </main>
  </div>;
}
