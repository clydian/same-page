import { ChevronRight, Megaphone, Plus } from "lucide-react";
import { useState } from "react";
import { useAppLocale, useMessages } from "../../i18n";
import type { Announcement } from "../../shared/announcements";
import { bodyLimit, titleLimit } from "../../shared/announcements";
import { useEventAccess } from "../events/access";
import { useLabels } from "../events/labels";
import { LibraryTaskDialog } from "../score-library/library-task-dialog";
import { useAnnouncements } from "./use-announcements";
import { useAnnouncementLabels } from "./labels";
import "../drive-entry/home.css";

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

type Draft = Pick<Announcement, "id" | "title" | "body"> & { revision?: number };
function Board({
  userId,
  choirId,
  writable,
  online,
  isOwner,
  recoverAccess,
}: NonNullable<ReturnType<typeof useEventAccess>>) {
  const t = useMessages("library");
  const labels = useAnnouncementLabels();
  const shared = useLabels();
  const [all, setAll] = useState(false);
  const [selected, select] = useState<string>();
  const [draft, setDraft] = useState<Draft>();
  const [deleting, setDeleting] = useState<Announcement>();
  const [failure, setFailure] = useState(false);
  const { data, busy, issue, request } = useAnnouncements(userId, choirId, writable, all);
  if (issue === "revoked") return null;
  const manage = data?.manage && writable && isOwner && issue !== "login";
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
  const close = () => {
    setFailure(false);
    if (draft) setDraft(undefined);
    else if (deleting) setDeleting(undefined);
    else if (selected) select(undefined);
    else setAll(false);
    if (issue === "conflict") void request();
  };
  const submit = async (change: object) => {
    setFailure(false);
    if (!(await request(change))) {
      setFailure(true);
      return;
    }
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
    <section className="home-panel drive-home-announcement">
      <div className="home-heading">
        <h2>
          <Megaphone size={19} aria-hidden="true" />
          {t("driveHomeAnnouncements")}
        </h2>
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
            className={more ? "home-add" : undefined}
            aria-label={labels.create}
            onClick={() => setDraft({ id: crypto.randomUUID(), title: "", body: "" })}
          >
            {more ? <Plus aria-hidden="true" size={20} /> : labels.create}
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
          title={draft.revision ? shared.edit : labels.create}
          onClose={close}
          busy={busy}
          size="compact"
        >
          <form
            className="entry-form dialog-form notice-form"
            onSubmit={(event) => {
              event.preventDefault();
              void submit({ ...draft, action: draft.revision ? "edit" : "publish" });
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
            {(failure || !writable) && (
              <div role="alert">
                {problem} {(!writable || issue === "login") && retry}
              </div>
            )}
            <div className="dialog-actions">
              <button type="button" className="secondary-button" disabled={busy} onClick={close}>
                {t("cancel")}
              </button>
              <button
                type="submit"
                className="primary-button"
                disabled={busy || !writable || !draft.title.trim() || !draft.body.trim()}
              >
                {busy ? shared.saving : draft.revision ? shared.save : labels.publish}
              </button>
            </div>
          </form>
        </LibraryTaskDialog>
      ) : deleting ? (
        <LibraryTaskDialog title={labels.confirm} onClose={close} busy={busy} size="compact">
          <p className="notice-copy">{deleting.title}</p>
          <p>{labels.permanent}</p>
          {(failure || !writable) && (
            <div role="alert">
              {problem} {(!writable || issue === "login") && retry}
            </div>
          )}
          <div className="dialog-actions">
            <button className="secondary-button" disabled={busy} onClick={close}>
              {t("cancel")}
            </button>
            <button
              className="primary-button notice-delete"
              disabled={busy || !writable}
              onClick={() => void submit({ action: "delete", id: deleting.id, revision: deleting.revision })}
            >
              {labels.remove}
            </button>
          </div>
        </LibraryTaskDialog>
      ) : current ? (
        <LibraryTaskDialog title={current.title} onClose={close} size="compact">
          <article className="notice-copy">
            <Stamp published={current.published} full />
            <p>{current.body}</p>
          </article>
          {manage && (
            <div className="dialog-actions">
              <button className="text-button" onClick={() => setDeleting(current)}>
                {labels.remove}
              </button>
              <button
                className="secondary-button"
                onClick={() =>
                  setDraft({
                    id: current.id,
                    title: current.title,
                    body: current.body,
                    revision: current.revision,
                  })
                }
              >
                {shared.edit}
              </button>
            </div>
          )}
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
    </section>
  );
}
