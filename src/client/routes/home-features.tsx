import { useAppLocale, useMessages } from "../../i18n";
import { FeatureAnimation } from "../components/feature-animation";
import { ProductFeatureSections } from "../components/product-feature-sections";
import { InstallButton } from "../install/install-entry";
import { useInstall } from "../install/install-context";
import overviewIllustration from "../assets/home/feature-overview.webp";
import overviewAnimation from "../assets/home/feature-overview-animation.webp";

const sections = ["notes", "player", "practice"] as const;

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

      <ProductFeatureSections />
      <HomeInstall />
    </div>
  );
}
