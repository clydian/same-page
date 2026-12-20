import { Settings2 } from 'lucide-react';
import { useMessages } from '../../i18n';
import { detectInstallGuide } from '../install/install-context';
import { CopyInstallLink } from '../install/install-entry';
import { MicrophoneSettings } from '../playback/microphone-notice';
import './microphone-guide.css';

export default function MicrophoneGuide() {
  const t = useMessages('practice');
  const platform = detectInstallGuide(navigator.userAgent, navigator.maxTouchPoints);
  const ios = platform === 'safari' || platform.startsWith('ios-');
  return <main className="microphone-guide">
    <h1>{t('sight.microphoneHelp')}</h1>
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
    <section>
      {t('sight.microphoneCopy')}
      <CopyInstallLink url={new URL('/help/mic', location.origin).href} />
    </section>
    {!ios && <details>
      <summary>{t('sight.microphoneMore')}</summary>
      <MicrophoneSettings />
    </details>}
  </main>;
}
