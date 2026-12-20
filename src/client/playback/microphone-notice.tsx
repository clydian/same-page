import { useEffect, useState } from 'react';
import { useMessages } from '../../i18n';
import { detectInstallGuide } from '../install/install-context';
import { checkMicrophoneSupport, type MicrophoneError } from './microphone';
import './microphone-notice.css';

// The browser owns the recovery prompt. Its control may produce a track
// even if the notice disappears while the prompt is open. Never retain it
// or start a session here: Retry owns capture and audio configuration.
function mountMicrophone(host: HTMLDivElement) {
  const control = document.createElement('microphone') as HTMLElement & { track?: MediaStreamTrack };
  control.addEventListener('track', () => control.track?.stop());
  host.replaceChildren(control);
  return () => control.remove();
}

function BlockedMicrophone() {
  const t = useMessages('practice');
  const [state, setState] = useState<PermissionState>();
  useEffect(() => {
    let active = true;
    let status: PermissionStatus | undefined;
    const update = () => setState(status?.state);
    async function observe() {
      try {
        checkMicrophoneSupport();
        const result = await navigator.permissions.query({ name: 'microphone' as PermissionName });
        if (!active || result.state !== 'denied') return;
        status = result;
        status.addEventListener('change', update);
        update();
      } catch { /* Leave manual instructions available. */ }
    }
    void observe();
    return () => {
      active = false;
      status?.removeEventListener('change', update);
    };
  }, []);

  if (state === 'granted' || state === 'prompt') return <p role="alert">{t('sight.microphoneUpdated')}</p>;
  const native = state === 'denied' && 'HTMLMicrophoneElement' in window;
  return <>
    <p role="alert">{t('sight.microphoneBlocked')}</p>
    {native && <div ref={mountMicrophone} />}
    <MicrophoneHelp expanded={!native} />
  </>;
}

function MicrophoneHelp({ expanded = false }: { expanded?: boolean }) {
  const t = useMessages('practice');
  const platform = detectInstallGuide(navigator.userAgent, navigator.maxTouchPoints);
  return <details open={expanded}>
    <summary>{t('sight.microphoneHelp')}</summary>
    <ol>
      {platform.startsWith('android') ? <>
        <li>{t('sight.microphoneAndroidSite', { site: location.host })}</li>
        <li>{t('sight.microphoneAndroidApp')}</li>
        <li>{t('sight.microphoneAndroidSwitch')}</li>
      </> : <li>{t(platform === 'desktop' ? 'sight.microphoneDesktop' : 'sight.microphoneIOS', { site: location.host })}</li>}
    </ol>
  </details>;
}

export function MicrophoneNotice({ error, minimized }: {
  error: MicrophoneError | 'audioInterrupted';
  minimized?: boolean;
}) {
  const t = useMessages('practice');
  return <div className={minimized ? 'visually-hidden' : 'microphone-notice'}>
    {error === 'microphoneBlocked' && !minimized
      ? <BlockedMicrophone />
      : <p role="alert">{t(`sight.${error}`)}</p>}
    {error === 'microphoneDenied' && !minimized && <MicrophoneHelp />}
  </div>;
}
