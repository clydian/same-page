import { useAppLocale, useMessages } from "../../i18n";
import { FeatureAnimation } from "../components/feature-animation";
import { InstallButton } from "../install/install-entry";
import { useInstall } from "../install/install-context";
import sharedLayersIllustration from "../assets/home/shared-layers.webp";
import sharedLayersAnimation from "../assets/home/shared-layers-animation.webp";
import personalLayerIllustration from "../assets/home/personal-layer.webp";
import personalLayerAnimation from "../assets/home/personal-layer-animation.webp";
import replacePdfIllustration from "../assets/home/replace-pdf.webp";
import replacePdfAnimation from "../assets/home/replace-pdf-animation.webp";
import offlineSyncIllustration from "../assets/home/offline-sync.webp";
import offlineSyncAnimation from "../assets/home/offline-sync-animation.webp";
import everyDeviceIllustration from "../assets/home/every-device.webp";
import everyDeviceAnimation from "../assets/home/every-device-animation.webp";
import overviewIllustration from "../assets/home/feature-overview.webp";
import overviewAnimation from "../assets/home/feature-overview-animation.webp";
import playerIllustration from "../assets/home/player-overview.webp";
import playerAnimation from "../assets/home/player-overview-animation.webp";
import singingIllustration from "../assets/home/singing-practice.webp";
import singingAnimation from "../assets/home/singing-practice-animation.webp";
import rhythmIllustration from "../assets/home/rhythm-practice.webp";
import rhythmAnimation from "../assets/home/rhythm-practice-animation.webp";

const sections = ["notes", "player", "practice"] as const;
const notes = [
  { key: "shared", poster: sharedLayersIllustration, animation: sharedLayersAnimation },
  { key: "personal", poster: personalLayerIllustration, animation: personalLayerAnimation },
  { key: "replace", poster: replacePdfIllustration, animation: replacePdfAnimation },
  { key: "offline", poster: offlineSyncIllustration, animation: offlineSyncAnimation },
  { key: "devices", poster: everyDeviceIllustration, animation: everyDeviceAnimation },
] as const;
const exercises = [
  { key: "singing", poster: singingIllustration, animation: singingAnimation },
  { key: "rhythm", poster: rhythmIllustration, animation: rhythmAnimation },
] as const;

export function HomeFeatureOverview() {
  const t = useMessages("entry");
  const { locale } = useAppLocale();
  const alt = new Intl.ListFormat(locale).format([
    t("feature.shared.title"),
    t("showcase.player.title"),
    t("showcase.practice.singing.title"),
    t("showcase.practice.rhythm.title"),
  ]);
  return <FeatureAnimation illustration={overviewIllustration} animation={overviewAnimation}
    label={t("home.features")} alt={alt} eager autoplay={false} />;
}

function HomeInstall() {
  const t = useMessages("system");
  const install = useInstall();
  if (!install || install.hidden) return null;

  return (
    <section className="home-install" aria-labelledby="home-install-title">
      <div className="home-feature-copy">
        <h2 id="home-install-title">{t("installEntry.install")}</h2>
        <p>{t("installEntry.rehearse")}</p>
      </div>
      <InstallButton className="primary-button" />
    </section>
  );
}

export function HomeFeatures() {
  const t = useMessages("entry");

  return (
    <div id="features" className="home-features">
      <nav className="home-feature-nav" aria-label={t("home.features")}>
        {sections.map(section => (
          <a key={section} href={`#feature-${section}`}>
            {t(`showcase.${section}.title`)}
          </a>
        ))}
      </nav>

      <section className="home-feature-section" id="feature-notes" aria-labelledby="notes-title">
        <header className="home-feature-heading">
          <h2 id="notes-title">{t("showcase.notes.title")}</h2>
        </header>
        <div className="home-feature-grid home-notes-grid">
          {notes.map(note => {
            const title = t(`feature.${note.key}.title`);
            return (
              <article className="home-feature-item" key={note.key} data-note-feature={note.key}>
                <div className="home-feature-copy">
                  <h3>{title}</h3>
                  <p>{t(`feature.${note.key}.description`)}</p>
                </div>
                <FeatureAnimation illustration={note.poster} animation={note.animation} label={title} />
              </article>
            );
          })}
        </div>
      </section>

      <section className="home-feature-section home-player" id="feature-player" aria-labelledby="player-title">
        <header className="home-feature-heading home-feature-copy">
          <h2 id="player-title">{t("showcase.player.title")}</h2>
          <p>{t("showcase.player.description")}</p>
        </header>
        <FeatureAnimation
          illustration={playerIllustration}
          animation={playerAnimation}
          label={t("showcase.player.title")}
          alt={t("showcase.player.alt")}
        />
      </section>

      <section className="home-feature-section" id="feature-practice" aria-labelledby="practice-title">
        <header className="home-feature-heading">
          <h2 id="practice-title">{t("showcase.practice.title")}</h2>
        </header>
        <div className="home-feature-grid">
          {exercises.map(exercise => {
            const title = t(`showcase.practice.${exercise.key}.title`);
            return (
              <article className="home-feature-item" key={exercise.key}>
                <div className="home-feature-copy">
                  <h3>{title}</h3>
                  <p>{t(`showcase.practice.${exercise.key}.description`)}</p>
                </div>
                <FeatureAnimation
                  illustration={exercise.poster}
                  animation={exercise.animation}
                  label={title}
                  alt={t(`showcase.practice.${exercise.key}.alt`)}
                />
              </article>
            );
          })}
        </div>
      </section>

      <HomeInstall />
    </div>
  );
}
