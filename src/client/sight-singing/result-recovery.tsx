import { useEffect, useEffectEvent } from 'react';
import { useMessages } from '../../i18n';
import { FeedbackMessage } from '../components/feedback-message';
import { useFeedbackMessage } from '../components/use-feedback-message';
import { startResultRecovery } from './pending-results';

export default function ResultRecovery({ userId }: { userId: string }) {
  const t = useMessages('practice');
  const feedback = useFeedbackMessage();
  const notify = useEffectEvent((saved: boolean) => {
    feedback.setMessage(t(saved ? 'resultSheet.submitted' : 'resultSheet.failed'), { duration: 5000 });
  });
  useEffect(() => {
    const controller = new AbortController();
    startResultRecovery(userId, controller.signal, saved => notify(saved));
    return () => controller.abort();
  }, [userId]);
  return <FeedbackMessage feedback={feedback} />;
}
