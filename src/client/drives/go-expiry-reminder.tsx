import { useEffect } from "react";
import { z } from "zod";
import { useAppLocale, useMessages } from "../../i18n";
import { FeedbackMessage } from "../components/feedback-message";
import { useFeedbackMessage } from "../components/use-feedback-message";
import { diagnosticFetch, parseDiagnosticResponse } from "../diagnostics/diagnostics";

const reminderSchema = z.object({ expiresAt: z.number() });

export function GoExpiryReminder({ choirId, userId }: { choirId: string; userId: string }) {
  const t = useMessages("entry");
  const { locale } = useAppLocale();
  const feedback = useFeedbackMessage();
  const { setMessage } = feedback;
  useEffect(() => {
    let current = true;
    async function checkReminder() {
      const response = await diagnosticFetch(`/api/choirs/${encodeURIComponent(choirId)}/billing/expiry-reminder`, {
        method: "POST", headers: { "x-same-page-owner-user-id": userId },
      });
      if (response.status !== 200) return;
      const { expiresAt } = await parseDiagnosticResponse(response, reminderSchema);
      if (current) setMessage(t("billingLive.expiryReminder", {
        date: new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(expiresAt),
      }), { duration: 10_000 });
    }
    // Defer until after mount so a discarded render does not consume a reminder.
    const timer = window.setTimeout(() => { void checkReminder().catch(() => undefined); }, 0);
    return () => { current = false; window.clearTimeout(timer); };
  }, [choirId, userId, locale, t, setMessage]);
  return <FeedbackMessage feedback={feedback} />;
}
