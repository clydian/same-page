import { supportedLocales, type AppLocale } from "../i18n/locales";

export const siteOrigin = "https://samepage.clyapps.com";
export const guides = {
  sharing: "choir-score-sharing",
  parts: "choral-part-practice",
  sight: "sight-singing-and-rhythm",
} as const;
export type Guide = keyof typeof guides;
export const guideIds = Object.keys(guides) as Guide[];

export function sitePath(locale: AppLocale, guide?: Guide) {
  const language = locale === "zh-Hans" ? "zh" : locale.toLowerCase();
  return "/" + language + "/" + (guide ? guides[guide] : "");
}

// The language-neutral entry keeps browser and saved-language selection.
// Each translated URL always opens in its advertised language.
export const sitePages = [
  { locale: "zh-Hans" as const, path: "/", guide: undefined },
  ...supportedLocales.flatMap(locale =>
    [undefined, ...guideIds].map(guide => ({ locale, guide, path: sitePath(locale, guide) })),
  ),
];

// Flat files avoid directory redirects and automatic .html URL rewriting.
export function websiteFile(path: string) {
  return path === "/" ? "index.html" : "pages/" + path.slice(1).replace(/\/$/, "").replaceAll("/", "_") + ".txt";
}
