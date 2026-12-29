import type { AppMessageKey } from "../../i18n/catalog-keys";
import { createDriveHref, loginHref } from "../auth/login-return";

export function Hero({ intro, entry, signedIn, screens, alt }: {
  intro: (key: AppMessageKey<"public-intro">) => string;
  entry: (key: AppMessageKey<"entry">) => string;
  signedIn?: boolean; screens: string; alt: string;
}) {
  return <section className="marketing-hero" aria-labelledby="page-title">
    <h1 id="page-title">{intro("home.title")}</h1>
    <p className="hero-description">{intro("metadata.summary")}</p>
    <div className="hero-actions">
      <a className="primary-button" href={signedIn ? "/app/drives" : "/app" + loginHref(createDriveHref)}>
        {entry(signedIn ? "home.myDrives" : "drive.create")}
      </a>
      <a className="sample-link" href="/app/sight-singing">{entry("home.publicPractice")}</a>
      <a className="sample-link" href="/sample">{entry("home.preview")}</a>
    </div>
    <img className="home-screens" src={screens} width={2520} height={1440} alt={alt} fetchPriority="high" />
  </section>;
}
