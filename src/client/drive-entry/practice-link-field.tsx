import { ArrowRight, Link2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useMessages } from "../../i18n";
import { receivedPracticePath } from "../sight-singing/received-link";

export function isShareFallback(search: string) {
  return search === "?share=invalid" || search === "?share=paste";
}

export function PracticeLinkField() {
  const t = useMessages("practice");
  const navigate = useNavigate();
  const { search } = useLocation();
  const field = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const [error, setError] = useState(search === "?share=invalid");

  return <form className="practice-link" autoComplete="off" onSubmit={event => {
    event.preventDefault();
    const input = field.current!;
    const path = receivedPracticePath([input.value], window.location.origin);
    if (path) {
      input.value = "";
      void navigate(path);
    } else {
      setError(true);
      input.focus();
      input.select();
    }
  }}>
    <div className="practice-link-field">
      <Link2 size={20} aria-hidden="true" />
      <input ref={field} inputMode="url" enterKeyHint="go" autoCapitalize="none" spellCheck={false} autoCorrect="off"
        aria-label={t("pasteLink")} placeholder={t("pasteLink")} onChange={() => setError(false)}
        aria-invalid={error} aria-describedby={error ? errorId : undefined} />
      <button type="submit" className="icon-button" aria-label={t("openExercise")}><ArrowRight size={20} aria-hidden="true" /></button>
    </div>
    {error && <p id={errorId} role="alert">{t("invalidLink")}</p>}
  </form>;
}
