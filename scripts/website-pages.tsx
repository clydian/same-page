import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { createTranslator } from "use-intl/core";
import { GuideLinks, Hero, RehearsalGuide } from "../src/client/routes/rehearsal-guides";
import { localeNames, supportedLocales } from "../src/i18n/locales";
import { siteOrigin, sitePages, sitePath } from "../src/shared/website-pages";

// Keep the website's single atomic publication point. The Worker picks one
// public fragment before sending the document. No per-request session data.
export function websitePages(screens: string) {
  const fragments = Object.fromEntries(sitePages.map(({ locale, guide, path }) => {
    const messages = (feature: string) => createTranslator({
      locale, onError(error) { throw error; }, messages: JSON.parse(readFileSync(`src/i18n/messages/${locale}/${feature}.json`, "utf8")),
    });
    const intro = messages("public-intro");
    const entry = messages("entry");
    const practice = messages("practice");
    const common = messages("common");
    const title = guide ? intro(`guides.${guide}`) + " · " + (locale.startsWith("zh") ? common("brandShort") + " " : "") + "SamePage" : intro("guides.title");
    const description = intro(guide === "sharing" ? "guides.shareTask" : guide === "parts" ? "guides.partTask" : guide === "sight" ? "guides.pitchTask" : "guides.summary").replaceAll("\n", " ");
    const url = siteOrigin + path;
    const schema = guide
      ? { "@type": "Article", headline: intro(`guides.${guide}`), url, inLanguage: locale }
      : { "@type": "WebSite", name: "SamePage", alternateName: ["合谱", "Same Page"], url: siteOrigin + "/" };
    const head = renderToStaticMarkup(<>
      <title>{title}</title>
      <meta name="description" content={description} />
      <link rel="canonical" href={url} />
      {supportedLocales.map(other => <link key={other} rel="alternate" hrefLang={other === "es-419" ? "es" : other} href={siteOrigin + sitePath(other, guide)} />)}
      <link rel="alternate" hrefLang="x-default" href={guide ? siteOrigin + sitePath("en", guide) : siteOrigin + "/"} />
      <meta property="og:title" content={title} />
      <meta property="og:description" content={description} />
      <meta property="og:url" content={url} />
      <meta property="og:image" content={siteOrigin + screens} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({ "@context": "https://schema.org", ...schema }).replaceAll("<", "\\u003c") }} />
    </>);
    const body = renderToStaticMarkup(<div className="marketing-page" data-public-home="">
      <header className="app-header">
        <a className="brand-link" href={sitePath(locale)}><img src="/icon-192.png" width="44" height="44" alt="" />{locale.startsWith("zh") && common("brandChinese")} Same Page</a>
        <nav className="app-header__actions"><a className="home-link" href="/pricing">{common("pricing")}</a><a className="home-link" href="/faq">FAQ</a><a href="/app/login">{entry("drive.login")}</a></nav>
      </header>
      {guide ? <RehearsalGuide {...{ locale, intro, entry, practice, guide }} /> : <main>
        <Hero {...{ entry, intro, screens }} alt={intro("guides.title")} />
        <GuideLinks {...{ locale, intro }} />
        <div className="rehearsal-guide">
          <h2>{intro("home.notes")}</h2><p>{intro("home.examples.shared.description")} {intro("home.examples.personal.description")}</p>
          <h2>{intro("home.player")}</h2><p>{intro("home.volume")} {intro("home.loop")}</p>
          <h2>{intro("home.practice")}</h2><p>{intro("showcase.practice.singing.description")} {intro("showcase.practice.rhythm.description")}</p>
        </div>
      </main>}
      <nav className="guide-links">
        <a href="/help">{common("help")}</a>
        {supportedLocales.map(other => <a key={other} lang={other} href={sitePath(other, guide)}>{localeNames[other]}</a>)}
      </nav>
    </div>);
    return [path, { head, body }];
  }));
  // Existing help and policy pages retain their own browser locale selection.
  const catalog = (feature: string) => JSON.parse(readFileSync(`src/i18n/messages/zh-Hans/${feature}.json`, "utf8"));
  const common = catalog("common");
  const entry = catalog("entry");
  const support = {
    faq: [catalog("system").installFaq.label, catalog("system").installFaq.question],
    help: [common.help, entry.help.lead],
    "help/mic": [catalog("practice").sight.microphoneHelp, catalog("practice").sight.microphoneAccessHint],
    pricing: [common.pricing, entry.pricing.heading],
    privacy: [common.privacy, entry.privacy.lead],
    refunds: [common.refunds],
    terms: [common.terms],
  };
  for (const [slug, [label, summary]] of Object.entries(support)) {
    const head = renderToStaticMarkup(<>
      <title>{label + " · " + common.appTitle}</title>
      {summary && <meta name="description" content={summary} />}
      <link rel="canonical" href={siteOrigin + "/" + slug} />
    </>);
    fragments["/" + slug] = { head, body: "" };
  }
  return '<script id="website-pages" type="application/json">' + JSON.stringify(fragments).replaceAll("<", "\\u003c") + '</script>';
}
