import { useMessages } from "../../i18n";
import type { ProductIntro } from "../../shared/public-intro";
import { FeatureAnimation } from "../components/feature-animation";
import { ProductFeatureSections } from "../components/product-feature-sections";
import { InstallButton } from "../install/install-entry";
import { useInstall } from "../install/install-context";
const sections = ["notes", "player", "practice"] as const;

export function HomeFeatureOverview({ content }: { content: ProductIntro }) {
  return <FeatureAnimation {...content.overview}
    label={content.features} eager autoplay={false} />;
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

export function HomeFeatures({ content }: { content?: ProductIntro }) {
  return (
    <div id="features" className="home-features">
      {content && <>
        <nav className="home-feature-nav" aria-label={content.features}>
          {sections.map(section => (
            <a key={section} href={`#feature-${section}`}>
              {content[section].title}
            </a>
          ))}
        </nav>
        <ProductFeatureSections content={content} />
      </>}
      <HomeInstall />
    </div>
  );
}
