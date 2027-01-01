import { supportedLocales, type AppLocale } from "../i18n/locales";

export const siteOrigin = "https://samepage.clyapps.com";

export function sitePath(locale: AppLocale) {
  if (locale === "en") return "/";
  return locale === "zh-Hans" ? "/zh/" : "/" + locale.toLowerCase() + "/";
}

export const sitePages = supportedLocales.map(locale => ({ locale, path: sitePath(locale) }));

// Flat files avoid directory redirects and automatic .html URL rewriting.
export function websiteFile(path: string) {
  return path === "/" ? "index.html" : "pages/" + path.slice(1).replace(/\/$/, "").replaceAll("/", "_") + ".txt";
}
