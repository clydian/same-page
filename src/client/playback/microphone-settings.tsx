import { Settings2 } from 'lucide-react';
import { useState } from 'react';
import { useMessages } from '../../i18n';
import CopyInstallLink from '../install/copy-install-link';
import { desktopInstallGuide, detectInstallGuide } from '../install/install-context';

function suggestedGuide(installed: boolean, device: ReturnType<typeof detectInstallGuide>, ua: string) {
  if (device.endsWith('-external')) return 'app';
  if (device === 'safari' || device === 'ios-chrome') {
    if (installed) return 'home';
    if (device === 'ios-chrome') return 'chromeIOS';
    return /Version\/.*Safari\//.test(ua) && !/FxiOS|EdgiOS|OPiOS/.test(ua) ? 'safari' : 'other';
  }
  if (installed) return 'app';
  if (/Firefox\//.test(ua)) return device === 'desktop' ? 'firefox' : 'other';
  if (/SamsungBrowser|OPR\/|YaBrowser|MQQBrowser/.test(ua)) return 'other';
  const browser = desktopInstallGuide(ua);
  return browser === 'safari' ? 'mac' : browser;
}

export function MicrophoneSettings({ installed = false, guide = false }) {
  const t = useMessages('practice');
  const site = location.host;
  const [choice, setChoice] = useState<string>();
  const ua = navigator.userAgent;
  const device = detectInstallGuide(ua, navigator.maxTouchPoints);
  const browser = choice ?? suggestedGuide(installed, device, ua);
  const home = browser === 'home';
  const app = browser === 'app';
  const safari = browser === 'safari' || browser === 'mac';
  const ios = browser === 'safari' || browser === 'chromeIOS' ||
    ((app || browser === 'other') && (device === 'safari' || device.startsWith('ios')));
  const android = !ios && browser !== 'mac' && device.startsWith('android');
  const system = ios ? 'mic.ios' : browser === 'mac' || /Macintosh/.test(ua) ? 'mic.macOS'
    : /Windows/.test(ua) ? 'mic.windows' : 'mic.system';
  const labels = {
    safari: 'Safari (iPhone / iPad)', mac: 'Safari (Mac)',
    chromeIOS: 'Chrome (iPhone / iPad)', chromium: 'Chrome / Edge (Android, PC, Mac)',
    firefox: 'Firefox (PC, Mac)', other: t('mic.other'), home: t('mic.home'), app: t('mic.app'),
  };

  return <>
    {guide && <label>{t('mic.environment')}
      <select value={browser} onChange={event => setChoice(event.target.value)}>
        {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>}
    {!home && !app && <ol>
      <li>{t('mic.site', { site })}</li>
      {browser === 'safari' && <>
        <li><svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <rect x="2" y="2" width="16" height="8" rx="2" /><path d="M2 14h16M2 18h11" />
        </svg>{t('mic.menu')}</li>
        <li>{t('mic.more')}</li>
        <li>{t('mic.scroll', { site })}</li>
        <li>{t('mic.row')}</li>
      </>}
      {browser === 'mac' && <li>{t('mic.mac', { site })}</li>}
      {browser === 'chromeIOS' && <li>{t('mic.chromeIOS')}</li>}
      {browser === 'chromium' && <>
        <li><Settings2 size={18} aria-hidden="true" />{t('mic.controls')}</li>
        <li>{t('mic.permissions')}</li>
      </>}
      {browser === 'firefox' && <>
        <li>{t('mic.firefox')}</li>
        <li>{t('mic.clear')}</li>
      </>}
      {browser === 'other' && <li>{t('mic.otherSite', { site })}</li>}
      {browser !== 'firefox' && <li>{t(safari ? 'mic.ask' : 'mic.allow')}</li>}
    </ol>}
    {home && <ol><li>{t('sight.microphoneHomeScreen')}</li></ol>}
    {!app && <p>{t('sight.microphoneReturn')}</p>}
    {(app || home) && <section>
      {t(home ? 'sight.microphoneSafariFallback' : 'mic.copy')}
      <CopyInstallLink url={new URL('/help/mic', location.origin).href} />
    </section>}
    {app && <p>{t('sight.microphoneReturn')}</p>}
    {guide && !home && <details key={browser}>
      <summary>{t('sight.microphoneMore')}</summary>
      <ol>
        {browser === 'chromium' && !/EdgA?\//.test(ua) && <li>{t('mic.chromeSettings')}</li>}
        <li>{t('mic.blocked', { site })}</li>
        {android ? <>
          <li>{t('sight.microphoneAndroidApp')}</li>
          <li>{t('mic.switch')}</li>
        </> : <li>{t(system)}</li>}
        <li>{t('sight.microphoneReturn')}</li>
      </ol>
    </details>}
  </>;
}
