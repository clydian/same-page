import { useMessages } from "../../i18n";
import type { ProductIntro } from "../../shared/public-intro";
import { FeatureAnimation } from "./feature-animation";

type Card = ProductIntro["player"];

function FeatureCards({ items, notes = false }: { items: Card[]; notes?: boolean }) {
  return <div className={notes ? "home-feature-grid home-notes-grid" : "home-feature-grid"}>
    {items.map(item => (
      <article className="home-feature-item" key={item.id} data-note-feature={notes ? item.id : undefined}>
        <div className="home-feature-copy">
          <h3>{item.title}</h3>
          <p>{item.description}</p>
        </div>
        <FeatureAnimation illustration={item.illustration} animation={item.animation}
          label={item.title} alt={item.alt} />
      </article>
    ))}
  </div>;
}

export function ProductFeatureSections({ content }: { content: ProductIntro }) {
  const { notes, player, practice } = content;
  return <>
    <section className="home-feature-section" id="feature-notes" aria-labelledby="notes-title">
      <header className="home-feature-heading"><h2 id="notes-title">{notes.title}</h2></header>
      <FeatureCards items={notes.items} notes />
    </section>
    <section className="home-feature-section home-player" id="feature-player" aria-labelledby="player-title">
      <header className="home-feature-heading home-feature-copy">
        <h2 id="player-title">{player.title}</h2>
        <p>{player.description}</p>
      </header>
      <FeatureAnimation illustration={player.illustration} animation={player.animation}
        label={player.title} alt={player.alt} />
    </section>
    <section className="home-feature-section" id="feature-practice" aria-labelledby="practice-title">
      <header className="home-feature-heading"><h2 id="practice-title">{practice.title}</h2></header>
      <FeatureCards items={practice.items} />
    </section>
  </>;
}

export function ProductIntroStatus({ pending, retry }: { pending: boolean; retry: () => void }) {
  const t = useMessages("entry");
  const common = useMessages("common");
  return <div className="product-intro-status">
    <p role="status">{pending ? common("routeLoading", { title: t("about.product") }) : common("productIntroUnavailable")}</p>
    {!pending && <button className="secondary-button" type="button" onClick={retry}>{common("retry")}</button>}
  </div>;
}
