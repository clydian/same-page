import { supportedLocales, type AppLocale } from "../i18n/locales";

export const siteOrigin = "https://samepage.clyapps.com";

export function sitePath(locale: AppLocale) {
  const language = locale === "zh-Hans" ? "zh" : locale.toLowerCase();
  return "/" + language + "/";
}

// The language-neutral entry keeps browser and saved-language selection.
// Each translated URL always opens in its advertised language.
export const sitePages = [
  { locale: "zh-Hans" as const, path: "/" },
  ...supportedLocales.map(locale => ({ locale, path: sitePath(locale) })),
];

// Flat files avoid directory redirects and automatic .html URL rewriting.
export function websiteFile(path: string) {
  return path === "/" ? "index.html" : "pages/" + path.slice(1).replace(/\/$/, "").replaceAll("/", "_") + ".txt";
}
