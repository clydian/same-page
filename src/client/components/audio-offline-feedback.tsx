import { useEffect } from "react";
import { useMessages } from "../../i18n";
import { FeedbackMessage } from "./feedback-message";
import { useFeedbackMessage } from "./use-feedback-message";

export function AudioOfflineFeedback({ onDismiss }: { onDismiss: () => void }) {
  const t = useMessages("practice");
  const feedback = useFeedbackMessage(t("audioOfflineHint"), { duration: 5000 });
  useEffect(() => {
    if (!feedback.message) onDismiss();
  }, [feedback.message, onDismiss]);
  return <FeedbackMessage feedback={feedback} />;
}
