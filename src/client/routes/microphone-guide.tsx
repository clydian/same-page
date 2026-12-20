import { Settings2 } from 'lucide-react';
import { useMessages } from '../../i18n';
import { detectInstallGuide, useInstall } from '../install/install-context';
import { MicrophoneGuideCopy, MicrophoneSettings } from '../playback/microphone-notice';
import './microphone-guide.css';

export default function MicrophoneGuide() {
  const t = useMessages('practice');
  const installed = useInstall()?.runningInApp;
  return <main className="microphone-guide">
    <h1>{t('sight.microphoneHelp')}</h1>
    {installed ? <MicrophoneSettings installed /> : <BrowserGuide />}
  </main>;
}

function BrowserGuide() {
  const t = useMessages('practice');
  const platform = detectInstallGuide(navigator.userAgent, navigator.maxTouchPoints);
  const ios = platform === 'safari' || platform.startsWith('ios-');
  return <>
    {ios ? <MicrophoneSettings /> : <>
      <div className="microphone-address" aria-hidden="true">
        <Settings2 size={22} />{location.host}
      </div>
      <ol>
        <li>{t('sight.microphoneControls')}</li>
        <li>{t('sight.microphoneAllow')}</li>
        <li>{t('sight.microphoneReturn')}</li>
      </ol>
    </>}
    <MicrophoneGuideCopy />
    {!ios && <details>
      <summary>{t('sight.microphoneMore')}</summary>
      <MicrophoneSettings />
    </details>}
  </>;
}
