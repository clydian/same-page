import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { createTranslator } from "use-intl/core";
import { FaqContent } from "../src/client/routes/faq-content";
import { Manual } from "../src/client/routes/manual";
import { MarketingPage } from "../src/client/routes/marketing-page";
import { sourceLocale, supportedLocales } from "../src/i18n/locales";
import { siteOrigin, sitePages, sitePath, websiteFile } from "../src/shared/website-pages";

// Finish all documents at build time. The Worker only streams the selected file.
export function websitePages(root: string, screens: string, bar: string, layer: string) {
  const shell = readFileSync(root + "/index.html", "utf8");
  const translations = (locale: string) => (feature: string) => createTranslator({
    locale, onError(error) { throw error; }, messages: JSON.parse(readFileSync(`src/i18n/messages/${locale}/${feature}.json`, "utf8")),
  });
  const fragments = Object.fromEntries(sitePages.map(({ locale, path }) => {
    const messages = translations(locale);
    const intro = messages("public-intro");
    const entry = messages("entry");
    const common = messages("common");
    const title = intro("metadata.title");
    const description = intro("metadata.summary").replaceAll("\n", " ");
    const url = siteOrigin + path;
    const schema = { "@type": "WebSite", name: "SamePage", alternateName: ["合谱", "Same Page"], url: siteOrigin + "/" };
    const head = renderToStaticMarkup(<>
      <title>{title}</title>
      <meta name="description" content={description} />
      <link rel="canonical" href={url} />
      {supportedLocales.map(other => <link key={other} rel="alternate" hrefLang={other === "es-419" ? "es" : other} href={siteOrigin + sitePath(other)} />)}
      <link rel="alternate" hrefLang="x-default" href={siteOrigin + "/"} />
      <meta property="og:title" content={title} />
      <meta property="og:description" content={description} />
      <meta property="og:url" content={url} />
      <meta property="og:image" content={siteOrigin + screens} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({ "@context": "https://schema.org", ...schema }).replaceAll("<", "\\u003c") }} />
    </>);
    const body = renderToString(<div className="page-with-footer">
      <MarketingPage {...{ locale, entry, intro, common, screens }} system={messages("system")} />
    </div>);
    return [path, { head, body }];
  }));
  // Existing help and policy pages retain their own browser locale selection.
  const messages = translations(sourceLocale);
  const common = messages("common");
  const entry = messages("entry");
  const t = messages("system");
  const practice = messages("practice");
  const intro = messages("public-intro");
  const support = {
    faq: [t("installFaq.label"), t("installFaq.question")],
    help: [entry("about.manual"), entry("help.lead")],
    "help/mic": [practice("sight.microphoneHelp"), practice("sight.microphoneAccessHint")],
    pricing: [common("pricing"), entry("pricing.heading")],
    privacy: [common("privacy"), entry("privacy.lead")],
    refunds: [common("refunds")],
    terms: [common("terms")],
  };
  for (const [slug, [label, summary]] of Object.entries(support)) {
    const head = renderToStaticMarkup(<>
      <title>{label + " · " + common("appTitle")}</title>
      {summary && <meta name="description" content={summary} />}
      <link rel="canonical" href={siteOrigin + "/" + slug} />
    </>);
    const body = slug === "help" || slug === "faq" ? renderToStaticMarkup(<div className="page-with-footer">
      <div className="privacy-page">
        <header className="manual-static"><a href="/">{common("home")}</a><h1>{label}</h1></header>
        {slug === "faq"
          ? <FaqContent {...{ common, t, practice, intro }} />
          : <Manual t={entry} bar={bar} layer={layer}
              links={{ install: intro("home.openInstall"), faq: support.faq[0], mic: support["help/mic"][0] }} />}
      </div>
    </div>) : "";
    fragments["/" + slug] = { head, body };
  }
  const render = (path: string) => {
    const { head, body } = fragments[path];
    const locale = sitePages.find(item => item.path === path)?.locale ?? sourceLocale;
    return shell.replace('lang="zh-Hans"', () => `lang="${locale}"`)
      .replace(/<meta\s+name="description"[^>]*>\s*/, "")
      .replace(/<title>.*?<\/title>/, () => head)
      .replace('<div id="root"></div>', () => `<div id="root">${body}</div>`);
  };
  mkdirSync(root + "/pages", { recursive: true });
  const hash = createHash("sha256");
  const files = Object.keys(fragments).filter(path => path !== "/").map(path => [websiteFile(path), path]);
  for (const [file, path] of files.sort()) {
    const html = render(path);
    hash.update(file).update(html);
    writeFileSync(root + "/" + file, html);
  }
  // A change confined to a translation must also change the atomic entry ETag.
  const revision = hash.digest("hex");
  writeFileSync(root + "/index.html", render("/").replace("</head>", `<meta name="website-pages" content="${revision}"></head>`));
}
