import type { ReactNode } from "react";
import { FREE_TRIAL_DRIVE_LIMITS } from "../../shared/free-trial-drive";

// Chapter ids are public bookmarks. Each topic uses either numbered steps or paragraphs.
const steps = (count: number) => ({ count });
const chapters = [
  ["start", { walkthrough: steps(7), install: 2, try: 1 }],
  ["files", { upload: 2, export: 2, trash: 2 }],
  ["materials", { reference: steps(7), offline: steps(3), use: 2, merge: steps(6) }],
  ["read", { navigation: 2, layers: 3 }],
  ["notes", { edit: steps(6), tools: 3, sync: 2 }],
  ["sharing", { newLayer: 1, share: 3, restore: 1 }],
  ["offline", { prepare: steps(6), storage: 2 }],
  ["practice", { open: steps(3), repetition: 2, loop: steps(5), views: 2, offline: steps(6) }],
  ["tools", { exercise: 3, publish: steps(10), results: 2, music: 2 }],
  ["members", { create: 2, permissions: 2, retention: 2 }],
  ["account", { sync: 2, leave: 2, delete: 2 }],
  ["questions", { finding: 2, sync: 2, offline: 2 }],
] as const;

type Props = {
  t: (key: string, values?: typeof FREE_TRIAL_DRIVE_LIMITS) => string;
  links: { install: string; faq: string; mic: string };
  bar: string;
  layer?: string;
  query?: string;
  search?: ReactNode;
};

export function Manual({ t, links: labels, bar, layer, query = "", search }: Props) {
  const term = query.trim().toLowerCase();
  const sections = chapters.map(([id, groups]) => ({
    id, title: t(`help.${id}.title`), intro: t(`help.${id}.intro`),
    topics: Object.entries(groups).map(([name, size]) => {
      const prefix = `help.${id}.${name}`;
      const ordered = typeof size !== "number";
      const length = ordered ? size.count : size;
      const lines = Array.from({ length }, (_, i) => t(`${prefix}.${ordered ? "step" : "paragraph"}${i + 1}`,
        name === "create" && i === 0 ? FREE_TRIAL_DRIVE_LIMITS : undefined));
      return { id: id + "-" + name, title: t(prefix + ".title"), ordered, lines };
    }),
  }));
  const feedback = { id: "diagnostics", title: t("about.feedback"), intro: t("help.feedbackHint") };
  const links = term ? [...sections.flatMap(section => [section, ...section.topics]), feedback].filter(item =>
    [item.title, ...("lines" in item ? item.lines : [item.intro])].some(line => line.toLowerCase().includes(term))
  ).sort((a, b) => Number(b.title.toLowerCase().includes(term)) - Number(a.title.toLowerCase().includes(term))) : sections;
  return <main className="privacy-document manual" aria-label={t("about.manual")}>
    <header id="contents" tabIndex={-1}>
      <p className="eyebrow">合谱 · Same Page</p>
      <h2>{t("help.contents")}</h2>
      <p>{t("help.lead")}</p>
      {search}
      <nav aria-label={t("help.contentsLabel")} aria-live="polite">
        {links.length ? <ul>{links.map(link => <li key={link.id}><a href={"#" + link.id}>{link.title}</a></li>)}</ul>
          : <p>{t("help.empty")}</p>}
      </nav>
    </header>
    {sections.map(section => <section key={section.id} aria-labelledby={section.id}>
      <h2 id={section.id} tabIndex={-1}>{section.title}</h2>
      <p>{section.intro}</p>
      {section.topics.map(topic => <div className="manual-topic" key={topic.id}>
        <h3 id={topic.id} tabIndex={-1}>{topic.title}</h3>
        {topic.ordered ? <ol>{topic.lines.map((line, index) => <li key={index}>{line}</li>)}</ol>
          : topic.lines.map(line => <p key={line}>{line}</p>)}
        {topic.id === "start-walkthrough" && <figure>
          <img src={bar} width="170" height="74" alt="" />
          <figcaption>{t("help.toolbar")}</figcaption>
        </figure>}
        {topic.id === "start-install" && <p><a href="/app/install">{labels.install}</a> · <a href="/faq">{labels.faq}</a></p>}
        {topic.id === "start-try" && <p><a href="/sample">{t("home.preview")}</a></p>}
        {topic.id === "materials-use" && <p><a href="#files-upload">{t("help.files.upload.title")}</a></p>}
        {topic.id === "notes-sync" && <p><a href="#questions-sync">{t("help.questions.sync.title")}</a></p>}
        {topic.id === "offline-prepare" && <p><a href="#practice-offline">{t("help.practice.offline.title")}</a></p>}
        {topic.id === "sharing-share" && layer && <img className="manual-layer" src={layer} width="428" height="267" loading="lazy" alt={t("help.layerImage")} />}
        {topic.id === "tools-exercise" && <p><a href="/help/mic">{labels.mic}</a></p>}
      </div>)}
      <a className="manual-back" href="#contents">{t("help.back")}</a>
    </section>)}
    <section aria-labelledby={feedback.id}>
      <h2 id={feedback.id} tabIndex={-1}>{feedback.title}</h2>
      <p>{feedback.intro}</p>
      <a href="/app/diagnostics">{t("help.sendFeedback")}</a>
    </section>
  </main>;
}
