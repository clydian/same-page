import { useMessages } from '../../i18n';
import { detectInstallGuide } from '../install/install-context';
import type { MicrophoneError } from './microphone';
import './microphone-notice.css';

export function MicrophoneNotice({ error, minimized }: {
  error: MicrophoneError | 'audioInterrupted';
  minimized?: boolean;
}) {
  const t = useMessages('practice');
  const platform = detectInstallGuide(navigator.userAgent, navigator.maxTouchPoints);
  const permission = error === 'microphoneBlocked' || error === 'microphoneDenied';
  return <div className={minimized ? 'visually-hidden' : 'microphone-notice'}>
    <p role="alert">{t(`sight.${error}`)}</p>
    {!minimized && permission && <details>
      <summary>{t('sight.microphoneHelp')}</summary>
      <ol>
        {platform.startsWith('android') ? <>
          <li>{t('sight.microphoneAndroidSite', { site: location.host })}</li>
          <li>{t('sight.microphoneAndroidApp')}</li>
          <li>{t('sight.microphoneAndroidSwitch')}</li>
        </> : <li>{t(platform === 'desktop' ? 'sight.microphoneDesktop' : 'sight.microphoneIOS', { site: location.host })}</li>}
      </ol>
    </details>}
  </div>;
}
