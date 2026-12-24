import { useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useMessages } from "../../i18n";
import { TaskHeader } from "../components/task-header";
import { receivedPracticePath } from "../sight-singing/received-link";

export default function OpenPracticeLink() {
  const { choirId } = useParams();
  const { search } = useLocation();
  const field = useRef<HTMLTextAreaElement>(null);
  const t = useMessages("practice");
  const navigate = useNavigate();
  const [error, setError] = useState(search === "?invalid");
  return <div className="app-page">
    <TaskHeader title={t("openLink")} backTo={choirId ? `/choirs/${choirId}/tools` : "/tools"} />
    <main className="page-shell workspace-main">
      <form className="practice-link-form" autoComplete="off" onSubmit={event => {
        event.preventDefault();
        const input = field.current!;
        const path = receivedPracticePath([input.value], window.location.origin);
        if (path) void navigate(path, { replace: true });
        else {
          setError(true);
          input.focus();
          input.select();
        }
      }}>
        <label htmlFor="practice-link">{t("pasteLink")}</label>
        <textarea ref={field} id="practice-link" rows={4} autoCapitalize="none" spellCheck={false} autoCorrect="off"
          aria-invalid={error} aria-describedby={error ? "link-error" : undefined} onChange={() => setError(false)} />
        {error && <span id="link-error" role="alert">{t("invalidLink")}</span>}
        <button className="primary-button" type="submit">{t("openExercise")}</button>
      </form>
    </main>
  </div>;
}
