import { useMessages } from "../../i18n";
import { FeatureAnimation } from "../components/feature-animation";
import { FeatureVideo } from "../components/feature-video";
import { InstallButton } from "../install/install-entry";
import sharedLayersIllustration from "../assets/home/shared-layers.webp";
import sharedLayersAnimation from "../assets/home/shared-layers-animation.webp";
import personalLayerIllustration from "../assets/home/personal-layer.webp";
import personalLayerAnimation from "../assets/home/personal-layer-animation.webp";
import replacePdfIllustration from "../assets/home/replace-pdf.webp";
import replacePdfAnimation from "../assets/home/replace-pdf-animation.webp";
import offlineSyncIllustration from "../assets/home/offline-sync.webp";
import offlineSyncAnimation from "../assets/home/offline-sync-animation.webp";
import everyDeviceIllustration from "../assets/home/every-device.webp";
import devicesVideo from "../assets/home/devices-demo.mp4";
import playerPoster from "../assets/home/player-poster.webp";
import playerVideo from "../assets/home/player-demo.mp4";
import singingPoster from "../assets/home/singing-poster.webp";
import singingVideo from "../assets/home/singing-demo.mp4";
import rhythmPoster from "../assets/home/rhythm-poster.webp";
import rhythmVideo from "../assets/home/rhythm-demo.mp4";

const sections = ["notes", "player", "practice"] as const;
const notes = [
  { key: "shared", poster: sharedLayersIllustration, animation: sharedLayersAnimation },
  { key: "personal", poster: personalLayerIllustration, animation: personalLayerAnimation },
  { key: "replace", poster: replacePdfIllustration, animation: replacePdfAnimation },
  { key: "offline", poster: offlineSyncIllustration, animation: offlineSyncAnimation },
  { key: "devices", poster: everyDeviceIllustration, video: devicesVideo },
] as const;
const playerFeatures = ["mixer", "degrees", "loop"] as const;
const exercises = [
  { key: "singing", poster: singingPoster, video: singingVideo },
  { key: "rhythm", poster: rhythmPoster, video: rhythmVideo },
] as const;

export function HomeFeatures() {
  const t = useMessages("entry");

  return (
    <div id="features" className="home-features">
      <nav className="home-feature-nav" aria-label={t("home.features")}>
        {sections.map(section => (
          <a key={section} href={`#feature-${section}`}>
            {t(`showcase.${section}.title`)} <span aria-hidden="true">↓</span>
          </a>
        ))}
      </nav>

      <section className="home-feature-section" id="feature-notes" aria-labelledby="notes-title">
        <header className="home-feature-heading">
          <h2 id="notes-title">{t("showcase.notes.title")}</h2>
          <p>{t("showcase.notes.description")}</p>
        </header>
        <div className="home-feature-grid home-notes-grid">
          {notes.map(note => {
            const title = t(`feature.${note.key}.title`);
            return (
              <article className="home-feature-item" key={note.key}>
                <div className="home-feature-copy">
                  <h3>{title}</h3>
                  <p>{t(`feature.${note.key}.description`)}</p>
                </div>
                {"animation" in note
                  ? <FeatureAnimation illustration={note.poster} animation={note.animation} label={title} />
                  : <FeatureVideo illustration={note.poster} video={note.video} label={title} />}
              </article>
            );
          })}
        </div>
        <div className="home-install"><InstallButton /></div>
      </section>

      <section className="home-feature-section home-player" id="feature-player" aria-labelledby="player-title">
        <header className="home-feature-heading">
          <h2 id="player-title">{t("showcase.player.title")}</h2>
          <p>{t("showcase.player.description")}</p>
        </header>
        <FeatureVideo illustration={playerPoster} video={playerVideo} label={t("showcase.player.title")} />
        <ul className="home-player-features">
          {playerFeatures.map(feature => <li key={feature}>{t(`showcase.player.${feature}`)}</li>)}
        </ul>
      </section>

      <section className="home-feature-section" id="feature-practice" aria-labelledby="practice-title">
        <header className="home-feature-heading">
          <h2 id="practice-title">{t("showcase.practice.title")}</h2>
          <p>{t("showcase.practice.description")}</p>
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
                <FeatureVideo illustration={exercise.poster} video={exercise.video} label={title} />
              </article>
            );
          })}
        </div>
      </section>
    </div>
  );
}
