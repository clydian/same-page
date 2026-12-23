import { guideIds, sitePath, type Guide } from "../../shared/website-pages";
import type { AppLocale } from "../../i18n/locales";
import type { AppMessageKey } from "../../i18n/catalog-keys";
import { createDriveHref, loginHref } from "../auth/login-return";

type Messages = {
  locale: AppLocale;
  intro: (key: AppMessageKey<"public-intro">) => string;
  entry: (key: AppMessageKey<"entry">) => string;
  practice: (key: AppMessageKey<"practice">) => string;
};

export function GuideLinks({ locale, intro, current }: Pick<Messages, "locale" | "intro"> & { current?: Guide }) {
  return <nav className="guide-links">
    {guideIds.filter(id => id !== current).map(id =>
      <a key={id} href={sitePath(locale, id)}>{intro(`guides.${id}`)}</a>)}
  </nav>;
}

export function Hero({ intro, entry, signedIn, screens, alt }: Pick<Messages, "intro" | "entry"> & {
  signedIn?: boolean; screens: string; alt: string;
}) {
  return <section className="marketing-hero" aria-labelledby="page-title">
    <h1 id="page-title">{intro("home.title")}</h1>
    <p className="hero-description">{intro("guides.summary")}</p>
    <div className="hero-actions">
      <a className="primary-button" href={signedIn ? "/app/drives" : "/app" + loginHref(createDriveHref)}>
        {entry(signedIn ? "home.myDrives" : "drive.create")}
      </a>
      <a className="sample-link" href="/sample">{entry("home.preview")}</a>
    </div>
    <img className="home-screens" src={screens} width={2520} height={1440} alt={alt} fetchPriority="high" />
  </section>;
}

export function RehearsalGuide({ guide, locale, intro, entry, practice }: Messages & { guide: Guide }) {
  const sharing = guide === "sharing";
  const sight = guide === "sight";
  return <main className="rehearsal-guide">
    <article>
      <h1>{intro(`guides.${guide}`)}</h1>
      <p className="guide-lead">{intro(sight ? "guides.rhythmTask" : sharing ? "guides.shareTask" : "guides.partTask")}</p>
      <div className="hero-actions">
        {sight ? <>
          <a className="primary-button" href="/app/tools/metronome">{practice("metronome")}</a>
          <a className="sample-link" href="/app/tools/pitch-monitor">{practice("pitchMonitor.title")}</a>
        </> : <>
          <a className="primary-button" href="/sample">{entry("home.preview")}</a>
          <a className="sample-link" href={"/app" + loginHref(createDriveHref)}>{entry("drive.create")}</a>
        </>}
      </div>
      {sharing ? <>
        <h2>{entry("help.members.create.title")}</h2>
        <p>{entry("help.start.walkthrough.step1")}</p>
        <p>{entry("help.files.upload.paragraph1")}</p>
        <p>{entry("help.members.create.paragraph2")}</p>
        <h2>{intro("home.examples.shared.title")}</h2>
        <p>{intro("home.examples.shared.description")} {entry("help.start.walkthrough.step3")}</p>
        <p>{entry("help.notes.edit.step1")} {entry("help.notes.edit.step3")}</p>
        <h2>{intro("home.examples.personal.title")}</h2>
        <p>{intro("home.examples.personal.description")} {entry("help.start.walkthrough.step5")}</p>
        <p>{entry("help.start.try.paragraph1")}</p>
        <a href="/help#members">{entry("help.members.title")}</a>
      </> : sight ? <>
        <h2>{practice("pitchMonitor.title")}</h2>
        <p>{intro("guides.pitchTask")}</p>
        <a href="/help/mic">{practice("sight.microphoneHelp")}</a>
        <h2>{intro("home.practice")}</h2>
        <p>{intro("guides.members")}</p>
        <p><strong>{practice("sightPractice")}</strong> · {intro("showcase.practice.singing.description")}</p>
        <p><strong>{practice("rhythmPractice")}</strong> · {intro("showcase.practice.rhythm.description")}</p>
        <a href="/app/drives">{entry("home.myDrives")}</a>
      </> : <>
        <h2>{entry("help.practice.open.title")}</h2>
        <p>{entry("help.practice.open.step1")}</p>
        <p>{entry("help.practice.open.step2")}</p>
        <h2>{entry("help.practice.repetition.title")}</h2>
        <p>{entry("help.practice.repetition.paragraph1")}</p>
        <p>{entry("help.practice.repetition.paragraph2")}</p>
        <h2>{intro("home.tabs.degrees")}</h2>
        <p>{intro("home.degrees")}</p>
        <a href="/help#practice">{entry("help.practice.offline.title")}</a>
      </>}
    </article>
    <GuideLinks locale={locale} intro={intro} current={guide} />
  </main>;
}
