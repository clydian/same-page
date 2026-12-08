import type { ProductIntro } from "../../shared/public-intro";
import { FeatureAnimation } from "./feature-animation";

type Card = ProductIntro["player"];

function FeatureCards({ items, bundled, notes = false }: { items: Card[]; bundled: Card[]; notes?: boolean }) {
  return <div className={notes ? "home-feature-grid home-notes-grid" : "home-feature-grid"}>
    {items.map(item => (
      <article className="home-feature-item" key={item.id} data-note-feature={notes ? item.id : undefined}>
        <div className="home-feature-copy">
          <h3>{item.title}</h3>
          <p>{item.description}</p>
        </div>
        <FeatureAnimation illustration={item.illustration} animation={item.animation}
          fallbackIllustration={bundled.find(card => card.id === item.id)?.illustration}
          label={item.title} alt={item.alt} />
      </article>
    ))}
  </div>;
}

export function ProductFeatureSections({ content, bundled }: { content: ProductIntro; bundled: ProductIntro }) {
  const { notes, player, practice } = content;
  return <>
    <section className="home-feature-section" id="feature-notes" aria-labelledby="notes-title">
      <header className="home-feature-heading"><h2 id="notes-title">{notes.title}</h2></header>
      <FeatureCards items={notes.items} bundled={bundled.notes.items} notes />
    </section>
    <section className="home-feature-section home-player" id="feature-player" aria-labelledby="player-title">
      <header className="home-feature-heading home-feature-copy">
        <h2 id="player-title">{player.title}</h2>
        <p>{player.description}</p>
      </header>
      <FeatureAnimation illustration={player.illustration} animation={player.animation}
        fallbackIllustration={bundled.player.illustration} label={player.title} alt={player.alt} />
    </section>
    <section className="home-feature-section" id="feature-practice" aria-labelledby="practice-title">
      <header className="home-feature-heading"><h2 id="practice-title">{practice.title}</h2></header>
      <FeatureCards items={practice.items} bundled={bundled.practice.items} />
    </section>
  </>;
}
