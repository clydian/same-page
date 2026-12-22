import { useEffect, useState } from 'react';
import { Headphones, X } from 'lucide-react';
import { useMessages } from '../../i18n';

export function useHeadphoneHint() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => setVisible(false), 3200);
    return () => clearTimeout(timer);
  }, [visible]);
  const t = useMessages('practice');
  const hint = visible && <div className="practice-notice">
    <Headphones size={17} aria-hidden="true" />
    <span role="status">{t('sight.audioGuidance')}</span>
    <button type="button" aria-label={t('sight.dismissAudioHint')} onClick={() => setVisible(false)}>
      <X size={17} aria-hidden="true" />
    </button>
  </div>;
  return [hint, setVisible] as const;
}
