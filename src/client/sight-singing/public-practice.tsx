import { ListPlus, Settings, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { useMessages } from '../../i18n';
import { TaskHeader } from '../components/task-header';
import { createPracticeCue } from './challenge-audio';
import { ChallengePracticeSettings, SingingReviewVolumes } from './challenge-practice-settings';
import { ChallengeRun } from './challenge-run';
import { useSingingBacking } from './use-singing-backing';
import { ChallengePartControl } from './challenge-setup-controls';
import { useApplicationIdentity } from '../auth/application-identity';
import { PublicQuestionEditor } from './public-question-editor';
import { usePublicCatalog, usePublicScore } from './public-catalog';
import { PracticePanel } from './practice-panel';
import { publicExercises } from './public-exercises';
import { preferredPracticePart } from './singing-part';
import { useChallengeMix } from './use-challenge-mix';
import './sight-singing.css';
import './sight-singing-workspace.css';

export default function PublicPractice() {
  const t = useMessages('practice');
  const entry = useMessages('entry');
  const { authenticatedUserId } = useApplicationIdentity();
  const { catalog, failed, refresh } = usePublicCatalog(authenticatedUserId);
  const [choice, setId] = useState<string>(publicExercises[0].id);
  const question = catalog?.questions.find(item => item.id === choice);
  const id = question || publicExercises.some(item => item.id === choice) ? choice : publicExercises[0].id;
  const version = question?.version ?? 0;
  const { score, loading, retry } = usePublicScore(id, version);
  const [preference, setPreference] = useState<{ exercise: string; track: string; saved: string }>();
  const selected = score && ((preference?.exercise === id
    ? score.parts.find(part => part.id === preference.track)
    : preferredPracticePart(score.parts, preference?.saved ?? null)) ?? score.parts[0]);
  const [practiceCue] = useState(createPracticeCue);
  const [mix, setMix] = useChallengeMix('public-exercises');
  const [pitchTraceEnabled, setPitchTraceEnabled] = useState(false);
  const [showSolfege, setShowSolfege] = useState(false);
  const [panel, setPanel] = useState<'settings' | 'mixer' | 'catalog' | null>(null);
  const [audioBusy, setAudioBusy] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const [reviewTools, setReviewTools] = useState<HTMLDivElement | null>(null);
  const playback = useSingingBacking(score?.document, selected);
  const picker = <ChallengePartControl label={t('sightPractice')} value={id} onChange={next => { retry(); setId(next); }}
    options={[...publicExercises.map(({ id, title }) => ({ id, label: entry(`home.${title}`) })),
      ...(catalog?.questions.map(({ id, title }) => ({ id, label: title })) ?? [])]} />;
  return <div className="app-page challenge-workspace" data-practice>
    <TaskHeader title={t('sightPractice')} subtitle={entry('home.publicLocal')} backTo="/" actions={
      <div className="challenge-header-actions">
        {catalog?.choirId && authenticatedUserId && <div className="challenge-standard-actions"><PracticePanel title={t('sight.publishPublic')} compact
          icon={<ListPlus size={19} aria-hidden="true" />} disabled={audioBusy || measuring}
          isOpen={panel === 'catalog'} onOpenChange={open => setPanel(open ? 'catalog' : null)}>
          <PublicQuestionEditor key={authenticatedUserId} choirId={catalog.choirId} userId={authenticatedUserId}
            selected={question} onSaved={() => { setPanel(null); setId(publicExercises[0].id); refresh(); }} />
        </PracticePanel></div>}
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
      {failed && <button type="button" className="text-button" onClick={refresh}>{t('sight.publishedError')} {t('retry')}</button>}
      {score && selected ? <ChallengeRun key={id} {...{ playback, practiceCue, selected, pitchTraceEnabled,
        showSolfege, mix, reviewTools, measuring }} document={score.document} parts={score.parts} questionVersion={version || 1}
        selectPart={choice => {
          const part = score.parts.find(part => part.id === choice);
          if (part) setPreference({ exercise: id, track: part.id, saved: JSON.stringify([part.id, part.label]) });
        }} panelOpen={panel !== null} onAudioBusy={setAudioBusy} onMeasure={setMeasuring}
        onScored={async () => undefined} exerciseControl={picker} />
        : <>{picker}{loading ? <p role="status">{t('sight.loading')}</p> : <>
          <p role="alert">{score ? t('sight.noMelody') : t('sight.questionMissing')}</p>
          <button type="button" className="secondary-button" onClick={() => { refresh(); retry(); }}>{t('retry')}</button>
        </>}</>}
    </main>
  </div>;
}
