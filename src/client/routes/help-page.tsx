import { ArrowDownRight, ChevronDown, ChevronRight, HardDrive, Layers, MessageCircle, MousePointer2, Music2 } from "lucide-react";
import { useLayoutEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useMessages } from "../../i18n";
import { FREE_TRIAL_DRIVE_LIMITS } from "../../shared/free-trial-drive";
import layers from "../assets/help/manual-layers.svg?no-inline";
import selection from "../assets/help/manual-selection.svg?no-inline";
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
  const reader = useMessages("reader");
  const player = useMessages("practice");
  const { hash, key } = useLocation();

  useLayoutEffect(() => {
    const target = document.getElementById(["#start", "#read", "#sharing"].includes(hash) ? "layers" : hash.slice(1));
    if (!target) return;
    const detail = target.closest("details");
    if (detail) detail.open = true;
    target.focus({ preventScroll: true });
    target.scrollIntoView();
  }, [hash, key]);

  const tasks = [
    {
      id: "layers", icon: Layers, src: layers,
      steps: [
        t("help.layers.display", { layers: reader("noteLayers") }),
        t("help.layers.edit", { layer: reader("myNotes") }),
        t("help.layers.share", { done: reader("done"), layers: reader("noteLayers"), manage: reader("manage"), shared: reader("memberShares") }),
      ],
      hint: t("help.layers.visibility"),
    },
    {
      id: "notes", icon: MousePointer2, src: selection,
      steps: [
        t("help.notes.select", { select: reader("select") }),
        t("help.notes.group"),
        t("help.notes.textGroup", { align: reader("alignTextBaselines") }),
      ],
      hint: t("help.notes.scope"),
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

  const readerTools = [
    t("help.toolbar.read", { tools: reader("showReaderTools"), more: reader("more"), layout: reader("layoutAndZoom") }),
    t("help.toolbar.write", { pen: reader("pen"), highlight: reader("highlighter"), text: reader("text"), shapes: reader("shapeTools") }),
    t("help.toolbar.change", { edit: reader("editText"), move: reader("moveNoteToLayer") }),
    t("help.toolbar.correct", { eraser: reader("eraser"), undo: reader("undo"), redo: reader("redo"), done: reader("done") }),
  ];

  const topics = [
    { id: "members", title: t("help.members.title"), items: [
      t("help.members.permissions", { settings: common("driveSettings"), members: common("membership") }),
      t("help.members.create", FREE_TRIAL_DRIVE_LIMITS),
      t("help.members.guest"),
    ] },
    { id: "restore-layer", title: t("help.sharing.title"), items: [
      t("help.sharing.restore", { manage: `${reader("noteLayers")} → ${reader("manage")}`, deleted: reader("deletedPersonalLayers") }),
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
              {id === "notes" && <div className="help-topics-list help-reader-tools">
                <details>
                  <summary id="reader-tools">{t("help.toolbar.title")}<ChevronDown size={18} aria-hidden="true" /></summary>
                  <ul>{readerTools.map(item => <li key={item}>{item}</li>)}</ul>
                </details>
              </div>}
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
