import { ChevronRight, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useAppLocale, useMessages } from "../../i18n";
import type { Announcement } from "../../shared/announcements";
import { bodyLimit, titleLimit } from "../../shared/announcements";
import { useEventAccess } from "../events/access";
import { useLabels } from "../events/labels";
import { LibraryTaskDialog } from "../score-library/library-task-dialog";
import { useUnsavedChangesGuard } from "../settings/use-unsaved-changes";
import { useAnnouncements } from "./use-announcements";
import { useAnnouncementLabels } from "./labels";

export default function Announcements() {
  const access = useEventAccess();
  return access ? <Board key={JSON.stringify([access.userId, access.choirId])} {...access} /> : null;
}

function Stamp({ published, full = false }: { published: number; full?: boolean }) {
  const { locale } = useAppLocale();
  const t = useLabels();
  const date = new Date(published);
  const today = new Date();
  const time = date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  return (
    <time dateTime={date.toISOString()}>
      {full
        ? date.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })
        : date.toDateString() === today.toDateString()
          ? t.today + " " + time
          : date.toLocaleDateString(locale, {
              month: "numeric",
              day: "numeric",
              year: date.getFullYear() === today.getFullYear() ? undefined : "numeric",
            })}
    </time>
  );
}

type Access = NonNullable<ReturnType<typeof useEventAccess>>;
type Draft = Pick<Announcement, "id" | "title" | "body"> & { base?: Announcement };
function Board(access: Access) {
  const [all, setAll] = useState(false);
  const state = useAnnouncements(access.userId, access.choirId, access.writable, all);
  if (state.issue === "revoked" || (!state.data && state.epoch)) return null;
  return <Content key={state.epoch} access={access} state={state} all={all} setAll={setAll} />;
}

function Content({
  access,
  state,
  all,
  setAll,
}: {
  access: Access;
  state: ReturnType<typeof useAnnouncements>;
  all: boolean;
  setAll: (value: boolean) => void;
}) {
  const { writable, online, recoverAccess } = access;
  const t = useMessages("library");
  const labels = useAnnouncementLabels();
  const shared = useLabels();
  const [selected, select] = useState<string>();
  const [draft, setDraft] = useState<Draft>();
  const [deleting, setDeleting] = useState<Announcement>();
  const [failure, setFailure] = useState(false);
  const { data, busy, issue, request } = state;
  const [conflict, setConflict] = useState(false);
  const [previous, setPrevious] = useState<Draft>();
  const dirty = Boolean(
    draft && (previous || draft.title !== (draft.base?.title ?? "") || draft.body !== (draft.base?.body ?? "")),
  );
  const { confirm, confirmation } = useUnsavedChangesGuard({ dirty });
  const manage = data?.manage && writable && issue !== "login" && issue !== "forbidden";
  const items = data?.items ?? [];
  const current = items.find((item) => item.id === selected);
  const more = data?.more || items.length > 2;
  const retry = (
    <button
      type="button"
      className="text-button"
      onClick={() => (writable && issue !== "login" ? void request() : void recoverAccess())}
    >
      {shared.retry}
    </button>
  );
  const problem =
    issue === "login"
      ? shared.login
      : !online
        ? shared.offline
        : !writable
          ? shared.reconnect
          : issue === "conflict"
            ? labels.conflict
            : shared.failed;
  const writeProblem = writable && !manage && issue !== "login" ? t("apiCurrentlyThereNoOperation") : problem;
  const close = async () => {
    if (busy || (dirty && (await confirm()) !== true)) return;
    setConflict(false);
    setPrevious(undefined);
    setFailure(false);
    if (draft) setDraft(undefined);
    else if (deleting) setDeleting(undefined);
    else if (selected) select(undefined);
    else setAll(false);
    if (issue === "conflict") void request();
  };
  const reload = async () => {
    if (!draft) return;
    const result = await request(undefined, true, true);
    const latest =
      result && result !== "conflict" && result.manage && result.items.find((item) => item.id === draft.id);
    if (!latest) {
      setFailure(true);
      return;
    }
    setPrevious(draft);
    setDraft({ id: latest.id, title: latest.title, body: latest.body, base: latest });
    setConflict(false);
    setFailure(false);
  };
  const submit = async (change: object) => {
    setFailure(false);
    const result = await request(change);
    if (!result || result === "conflict") {
      if (result === "conflict" && draft) {
        setConflict(true);
        return;
      }
      setFailure(true);
      return;
    }
    setPrevious(undefined);
    setDraft(undefined);
    setDeleting(undefined);
    select(undefined);
    setAll(false);
  };
  const row = (item: Announcement) => (
    <button key={item.id} className="home-row" onClick={() => select(item.id)}>
      <strong>{item.title}</strong>
      <Stamp published={item.published} />
      <small>{item.body}</small>
    </button>
  );
  return (
    <>
      <div className="home-heading">
        {more && (
          <button
            onClick={() => {
              setAll(true);
              void request(undefined, true);
            }}
          >
            {labels.all}
            <ChevronRight size={17} aria-hidden="true" />
          </button>
        )}
        {manage && (
          <button
            className="home-add"
            title={labels.create}
            aria-label={labels.create}
            onClick={() => setDraft({ id: crypto.randomUUID(), title: "", body: "" })}
          >
            <Plus aria-hidden="true" size={20} />
          </button>
        )}
      </div>
      {data ? (
        items.length ? (
          items.slice(0, 2).map(row)
        ) : (
          <p>{t("driveHomeNoAnnouncements")}</p>
        )
      ) : issue || !online ? (
        <p>
          {problem} {retry}
        </p>
      ) : null}
      {draft ? (
        <LibraryTaskDialog
          preserveOnNavigate={dirty}
          title={draft.base ? shared.edit : labels.create}
          onClose={close}
          busy={busy}
          size="compact"
        >
          <form
            className="entry-form dialog-form notice-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (conflict || busy || !manage) return;
              void submit({
                id: draft.id,
                title: draft.title,
                body: draft.body,
                revision: draft.base?.revision,
                action: draft.base ? "edit" : "publish",
              });
            }}
          >
            <label>
              {labels.title}
              <input
                required
                disabled={busy}
                maxLength={titleLimit}
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              />
            </label>
            <label>
              {labels.body}
              <textarea
                required
                disabled={busy}
                rows={7}
                maxLength={bodyLimit}
                value={draft.body}
                onChange={(e) => setDraft({ ...draft, body: e.target.value })}
              />
            </label>
            {previous && (
              <details open className="notice-copy">
                <summary>{t("materials.unsavedDraft")}</summary>
                <p>{previous.title}</p>
                <p>{previous.body}</p>
              </details>
            )}
            {(failure || conflict || !manage) && (
              <div role="alert">
                {conflict && manage ? (failure ? t("materials.reloadFailed") : shared.conflict) : writeProblem}{" "}
                {(!writable || issue === "login") && retry}
              </div>
            )}
            <div className="dialog-actions">
              <button type="button" className="secondary-button" disabled={busy} onClick={close}>
                {t("cancel")}
              </button>
              {conflict ? (
                <button
                  type="button"
                  className="primary-button"
                  disabled={!manage || busy}
                  onClick={() => void reload()}
                >
                  {t("materials.reloadLatest")}
                </button>
              ) : (
                <button
                  type="submit"
                  className="primary-button"
                  disabled={
                    busy ||
                    !manage ||
                    !draft.title.trim() ||
                    !draft.body.trim() ||
                    (draft.title === draft.base?.title && draft.body === draft.base.body)
                  }
                >
                  {busy ? shared.saving : draft.base ? shared.save : labels.publish}
                </button>
              )}
            </div>
          </form>
          {confirmation}
        </LibraryTaskDialog>
      ) : deleting ? (
        <LibraryTaskDialog title={labels.confirm} onClose={close} busy={busy} size="compact">
          <p className="notice-copy">{deleting.title}</p>
          <p>{labels.permanent}</p>
          {(failure || !manage) && (
            <div role="alert">
              {writeProblem} {(!writable || issue === "login") && retry}
            </div>
          )}
          <div className="dialog-actions">
            <button className="secondary-button" disabled={busy} onClick={close}>
              {t("cancel")}
            </button>
            <button
              className="primary-button notice-delete"
              disabled={busy || !manage}
              onClick={() => void submit({ action: "delete", id: deleting.id, revision: deleting.revision })}
            >
              {labels.remove}
            </button>
          </div>
        </LibraryTaskDialog>
      ) : current ? (
        <LibraryTaskDialog
          title={current.title}
          onClose={close}
          size="compact"
          headerActions={manage && (
            <>
              <button
                className="icon-button"
                aria-label={shared.edit}
                title={shared.edit}
                onClick={() => setDraft({ id: current.id, title: current.title, body: current.body, base: current })}
              >
                <Pencil size={20} aria-hidden="true" />
              </button>
              <button
                className="icon-button"
                aria-label={labels.remove}
                title={labels.remove}
                onClick={() => setDeleting(current)}
              >
                <Trash2 size={20} aria-hidden="true" />
              </button>
            </>
          )}
        >
          <article className="notice-copy">
            <Stamp published={current.published} full />
            <p>{current.body}</p>
          </article>
        </LibraryTaskDialog>
      ) : all ? (
        <LibraryTaskDialog title={labels.all} onClose={close} size="tall">
          {items.map(row)}
          {data?.more &&
            (issue || !writable ? (
              <p>
                {problem} {retry}
              </p>
            ) : (
              <progress aria-label={labels.all} />
            ))}
          {!items.length && <p>{t("driveHomeNoAnnouncements")}</p>}
        </LibraryTaskDialog>
      ) : null}
    </>
  );
}
