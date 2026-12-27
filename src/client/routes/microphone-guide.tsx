import { useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { useMessages } from '../../i18n';
import { displayMode } from '../install/install-context';
import { MicrophoneSettings } from '../playback/microphone-settings';
import './microphone-guide.css';

export default function MicrophoneGuide() {
  const t = useMessages('practice');
  const common = useMessages('common');
  const mode = displayMode();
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
    <MicrophoneSettings installed={mode !== 'browser' && mode !== 'fullscreen'} guide />
  </main>;
}
