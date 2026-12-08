import { ArrowDownRight, BookOpen, ChevronDown, ChevronRight, HardDrive, MessageCircle, Music2, Pencil } from "lucide-react";
import { useLayoutEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useMessages } from "../../i18n";
import { FREE_TRIAL_DRIVE_LIMITS } from "../../shared/free-trial-drive";
import findScore from "../assets/help/manual-find-score.svg?no-inline";
import notes from "../assets/help/manual-notes.svg?no-inline";
import offline from "../assets/help/manual-offline.svg?no-inline";
import practice from "../assets/help/manual-practice.svg?no-inline";
import { TaskHeader } from "../components/task-header";
import "./help-page.css";

function ManualIllustration({ src, alt }: { src: string; alt: string }) {
  const [unavailable, setUnavailable] = useState(false);
  return unavailable ? null : (
    <img className="help-illustration" src={src} alt={alt} width={576} height={328}
      loading="lazy" decoding="async" onError={() => setUnavailable(true)} />
  );
}

export default function HelpPage() {
  const t = useMessages("entry");
  const common = useMessages("common");
  const library = useMessages("library");
  const reader = useMessages("reader");
  const player = useMessages("practice");
  const { hash, key } = useLocation();

  useLayoutEffect(() => {
    const target = document.getElementById(hash === "#start" ? "read" : hash.slice(1));
    if (!target) return;
    const detail = target.closest("details");
    if (detail) detail.open = true;
    target.focus({ preventScroll: true });
    target.scrollIntoView();
  }, [hash, key]);

  const tasks = [
    {
      id: "read", icon: BookOpen, src: findScore,
      steps: [
        t("help.read.drive"),
        t("help.read.search", { search: library("driveHeaderSearchSheetMusic") }),
        t("help.read.reveal", { tools: reader("showReaderTools") }),
      ],
      hint: t("help.read.layout", { more: reader("more"), layout: reader("layoutAndZoom") }),
    },
    {
      id: "notes", icon: Pencil, src: notes,
      steps: [
        t("help.notes.edit"),
        t("help.notes.mark", { layer: reader("myNotes") }),
        t("help.notes.finish", { done: reader("done"), more: reader("more"), sync: reader("noteSaveAndSync") }),
      ],
      hint: t("help.notes.visibility", { layers: reader("noteLayers") }),
    },
    {
      id: "offline", icon: HardDrive, src: offline,
      steps: [
        t("help.offline.open", { more: reader("more"), offline: reader("offlineUse") }),
        t("help.offline.save", { save: reader("saveForOffline"), update: reader("updateOfflineCopy") }),
        t("help.offline.check", { ready: reader("offlineAvailable") }),
      ],
      hint: t("help.offline.install"),
    },
    {
      id: "practice", icon: Music2, src: practice,
      steps: [
        t("help.practice.open", { scores: player("practiceScores") }),
        t("help.practice.choose"),
        t("help.practice.play", { play: player("play"), settings: player("settings"), loop: player("loop") }),
      ],
      hint: t("help.practice.offline", { settings: player("settings"), ready: player("offlineReady") }),
    },
  ] as const;

  const topics = [
    { id: "members", title: t("help.members.title"), items: [
      t("help.members.permissions", { settings: common("driveSettings"), members: common("membership") }),
      t("help.members.create", FREE_TRIAL_DRIVE_LIMITS),
      t("help.members.guest"),
    ] },
    { id: "sharing", title: t("help.sharing.title"), items: [
      t("help.sharing.share", { layers: reader("noteLayers"), manage: reader("managePersonalLayers"), shared: reader("memberShares") }),
      t("help.sharing.restore", { manage: reader("managePersonalLayers"), deleted: reader("deletedPersonalLayers") }),
    ] },
    { id: "files", title: t("help.files.title"), items: [
      t("help.files.replace"),
      t("help.files.restore", { trash: common("trash") }),
    ] },
    { id: "account", title: t("help.account.title"), items: [
      t("help.account.devices"),
      t("help.account.leave"),
      t("help.account.delete"),
    ] },
    { id: "questions", title: t("help.questions.title"), items: [
      t("help.questions.sync", { more: reader("more"), sync: reader("noteSaveAndSync") }),
      t("help.questions.storage", { storage: common("localStorage") }),
    ] },
  ] as const;

  return (
    <div className="help-page">
      <TaskHeader title={common("help")} backTo="/drives" />
      <main className="help-shell" aria-label={common("help")}>
        <header className="help-overview" id="contents" tabIndex={-1}>
          <p>{t("help.lead")}</p>
          <nav className="help-menu" aria-label={t("help.contents")}>
            {tasks.map(({ id, icon: Icon }) => (
              <Link key={id} replace to={`#${id}`}>
                <Icon size={20} aria-hidden="true" />
                <span>{t(`help.${id}.title`)}</span>
                <ArrowDownRight size={16} aria-hidden="true" />
              </Link>
            ))}
          </nav>
          <Link replace className="help-more-link" to="#more-help">{t("help.more")}</Link>
        </header>
        <div className="help-tasks">
          {tasks.map(({ id, src, steps, hint }) => (
            <section className="help-task" key={id} aria-labelledby={id}>
              <h2 id={id} tabIndex={-1}>{t(`help.${id}.title`)}</h2>
              <div className="help-task-body">
                <ManualIllustration src={src} alt={t(`help.${id}.alt`)} />
                <div className="help-task-copy">
                  <ol className="help-steps" role="list">
                    {steps.map((step, index) => (
                      <li key={index}><span aria-hidden="true">{index + 1}</span><p>{step}</p></li>
                    ))}
                  </ol>
                  <p className="help-task-hint">{hint}</p>
                </div>
              </div>
            </section>
          ))}
        </div>
        <section className="help-support" aria-labelledby="more-help">
          <h2 id="more-help" tabIndex={-1}>{t("help.more")}</h2>
          <div className="help-topics-list">
            {topics.map(({ id, title, items }) => (
              <details key={id}>
                <summary id={id}>{title}<ChevronDown size={18} aria-hidden="true" /></summary>
                <div>
                  {items.map(item => <p key={item}>{item}</p>)}
                  {id === "members" && <Link to="/privacy">{t("help.members.retention")}</Link>}
                  {id === "account" && <Link to="/user">{common("account")}</Link>}
                </div>
              </details>
            ))}
          </div>
          <Link className="help-feedback" to="/diagnostics">
            <MessageCircle size={20} aria-hidden="true" />
            <span>{common("reportProblem")}</span>
            <ChevronRight size={18} aria-hidden="true" />
          </Link>
        </section>
      </main>
    </div>
  );
}
