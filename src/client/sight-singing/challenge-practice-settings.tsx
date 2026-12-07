import { Switch } from 'react-aria-components';
import { useMessages } from '../../i18n';
import { PracticeDisclosure, PracticeHelp, PracticeVolume } from '../playback/practice-setting';
import { ChallengeLatencySetting } from './challenge-latency-setting';
import type { ChallengeMix } from './use-challenge-mix';
import '../playback/practice-player.css';

export function ChallengePracticeSettings({ pitchTraceEnabled, setPitchTraceEnabled, showSolfege, setShowSolfege, mix, setMix, audioBusy, measuring, onMeasure }: {
  pitchTraceEnabled: boolean; setPitchTraceEnabled: (enabled: boolean) => void;
  showSolfege: boolean; setShowSolfege: (enabled: boolean) => void;
  audioBusy: boolean; measuring: boolean; onMeasure: (busy: boolean) => void;
  mix: ChallengeMix; setMix: (change: (current: ChallengeMix) => ChallengeMix) => void;
}) {
  const t = useMessages('practice');
  const metronomeTitle = t('metronome');
  return <>
    <Switch className="challenge-settings-switch" isSelected={showSolfege} onChange={setShowSolfege}>
      <span>{t('scaleDegrees')}</span><span className="challenge-settings-switch-track" aria-hidden="true" />
    </Switch>
    <Switch className="challenge-settings-switch" isSelected={pitchTraceEnabled} onChange={setPitchTraceEnabled}>
      <span>{t('sight.pitchMonitor')}</span><span className="challenge-settings-switch-track" aria-hidden="true" />
    </Switch>
    <div className="challenge-metronome-setting">
      <span>{metronomeTitle}</span>
      <PracticeHelp title={metronomeTitle}>{t('sight.metronomeHelp')}</PracticeHelp>
      <Switch className="challenge-settings-switch" isSelected={mix.metronome} aria-label={metronomeTitle}
        onChange={metronome => setMix(current => ({ ...current, metronome }))}>
        <span className="challenge-settings-switch-track" aria-hidden="true" />
      </Switch>
    </div>
    <ChallengeLatencySetting value={mix.latency} mode={mix.delayMode} audioBusy={audioBusy || measuring} onMeasure={onMeasure}
      onMode={delayMode => setMix(current => ({ ...current, delayMode }))}
      onChange={latency => setMix(current => ({ ...current, latency, automaticLatency: undefined }))} />
    <div className="challenge-mixer">
      <PracticeDisclosure title={t('sight.mixer')}>
        <PracticeVolume title={t('sight.replayVoice')} value={mix.voice} onChange={voice => setMix(current => ({ ...current, voice }))} />
        <PracticeVolume title={t('sight.replayAnswer')} value={mix.answer} onChange={answer => setMix(current => ({ ...current, answer }))} />
        <PracticeVolume title={t('sight.ensembleBacking')} value={mix.backing} onChange={backing => setMix(current => ({ ...current, backing }))} />
        <PracticeVolume title={t('sight.sustainedTonic')} value={mix.tonic} onChange={tonic => setMix(current => ({ ...current, tonic }))} />
      </PracticeDisclosure>
    </div>
  </>;
}
