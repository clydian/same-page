import { useEffect, useState } from "react";
import { useMessages } from "../../i18n";
import { diagnosticFetch } from "../diagnostics/diagnostics";

export function CreditBalance({ userId, choirId }: { userId: string; choirId?: string }) {
  const t = useMessages("practice");
  const [balance, setBalance] = useState<number>();
  useEffect(() => {
    const controller = new AbortController();
    const path = choirId ? `/api/choirs/${encodeURIComponent(choirId)}/transcription/credits` : "/api/user/credits";
    void diagnosticFetch(path, { headers: { "X-Same-Page-Owner-User-Id": userId }, cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) return;
        const data: { balance: number } = await response.json();
        if (!controller.signal.aborted && Number.isSafeInteger(data.balance)) setBalance(data.balance);
      }).catch(() => {});
    return () => controller.abort();
  }, [choirId, userId]);
  if (balance === undefined) return null;
  return <section className={choirId ? "management-row" : "personal-settings-data"}>
    <h2>{t(choirId ? "transcription.drive" : "transcription.personal")} · {balance}</h2>
    <p>{t("transcription.title")} · {t("transcription.rate")}</p>
  </section>;
}
