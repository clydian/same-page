import { useState } from 'react';
import { ArrowLeft, Settings2 } from 'lucide-react';
import { useMessages } from '../../i18n';
import { detectInstallGuide, useInstall } from '../install/install-context';
import { MicrophoneGuideCopy, MicrophoneSettings } from '../playback/microphone-notice';
import './microphone-guide.css';

export default function MicrophoneGuide() {
  const t = useMessages('practice');
  const common = useMessages('common');
  const installed = useInstall()?.runningInApp;
  const [showFallback, setShowFallback] = useState(false);
  function goBack() {
    // A browser may open the guide in the current tab or in a fresh one.
    // Never reconstruct the original session from a URL or reload the tool.
    if (window.history.length > 1) {
      window.history.back();
      return;
    }
    window.close();
    // Some browsers refuse to close a tab opened from a pasted link.
    setShowFallback(true);
  }
  return <main className="microphone-guide">
    <button type="button" className="text-button microphone-guide-back" onClick={goBack}>
      <ArrowLeft size={20} aria-hidden="true" />{common('back')}
    </button>
    {showFallback && <p role="status">{t('sight.microphoneReturn')} <a href="/">{common('backHome')}</a></p>}
    <h1>{t('sight.microphoneHelp')}</h1>
    <p>{t('sight.microphoneAccessHint')}</p>
    {installed ? <MicrophoneSettings installed /> : <BrowserGuide />}
  </main>;
}

function BrowserGuide() {
  const t = useMessages('practice');
  const platform = detectInstallGuide(navigator.userAgent, navigator.maxTouchPoints);
  const ios = platform === 'safari' || platform.startsWith('ios-');
  return <>
    {ios ? <MicrophoneSettings /> : <>
      <p>{t('sight.microphoneBrowser')}</p>
      <div className="microphone-address">
        <Settings2 size={22} aria-hidden="true" />{location.host}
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
