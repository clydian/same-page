import { FeedbackMessage } from "../components/feedback-message";
import { useFeedbackMessage } from "../components/use-feedback-message";
import { useMessages } from "../../i18n";
import { prepareInstallLink } from "./install-transfer";
import { useEffect, useState } from "react";
import { Button } from "react-aria-components";

export default function CopyInstallLink({ url, copied, label, addressOnFailure }: { url?: string; copied?: string; label?: string; addressOnFailure?: boolean } = {}) {
  const t = useMessages("system");
  const feedback = useFeedbackMessage();
  const { message, setMessage } = feedback;
  const drive = /^\/app\/choirs\/([^/]+)/.exec(window.location.pathname)?.[1];
  const [prepared, setPrepared] = useState<{ drive: string; url: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const link = url ?? (prepared?.drive === drive ? prepared?.url : null) ?? (drive ? "" : `${window.location.origin}/app/install`);
  useEffect(() => {
    if (url || !drive) return;
    const controller = new AbortController();
    void prepareInstallLink(drive, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      setPrepared({ drive, url: value ?? new URL(`/app/choirs/${encodeURIComponent(drive)}`, window.location.origin).href });
      if (!value) setMessage("installEntry.signInAfterSwitch");
    }).catch(() => { if (!controller.signal.aborted) setMessage("installEntry.linkFailed"); });
    return () => controller.abort();
  }, [url, drive, attempt, setMessage]);
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); setMessage("installEntry.copied", { duration: 5000 }); }
    catch { setMessage("installEntry.copyManually", addressOnFailure ? undefined : { duration: 5000 }); }
  };
  if (!link) return <div className="install-copy"><p role="status">{t(message || "installEntry.preparing")}</p>{message && <Button onPress={() => { setMessage(""); setAttempt(value => value + 1); }}>{t("installEntry.retry")}</Button>}</div>;
  const text = message === "installEntry.copied" && copied ? copied : message ? t(message) : null;
  const manual = message === "installEntry.copyManually";
  return <div className="install-copy">
    <Button className="secondary-button" onPress={() => void copy()}>{label ?? t("installEntry.copy")}</Button>
    {addressOnFailure && manual && <p role="status">{text}</p>}
    {(!addressOnFailure || manual) && <input aria-label={t("installEntry.webAddress")} readOnly value={link} onFocus={event => event.target.select()} />}
    {!(addressOnFailure && manual) && <FeedbackMessage feedback={{ ...feedback, message: text }} />}
  </div>;
}
