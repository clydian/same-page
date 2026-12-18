import { lyricSizeRange } from '@same-page/player/notation-size';
import type { SolfegeCoverage, SolfegeFormat } from "@same-page/player";

export type InterfaceTheme = "system" | "light" | "dark";
export type PaperTheme = "original" | "soft" | "inverted";
export type XmlSolfegePart = {
  id: number;
  name: string | null;
  source?: string;
};
export type AppearancePreferences = {
  interfaceTheme: InterfaceTheme;
  lightPaper: PaperTheme;
  darkPaper: PaperTheme;
  invertAnnotations: boolean;
  /** Lyric units at the original .6 score scale. */
  lyricSize?: number;
  solfegeSize?: number;
  xmlSolfegeMode?: "annotation" | "hybrid";
  xmlSolfegeFormat?: SolfegeFormat;
  xmlSolfegeCoverage?: SolfegeCoverage;
  xmlSolfegePart?: XmlSolfegePart | "exclude-instruments";
};
export const solfegeSizeRange = { minValue: .5, maxValue: 1.5, step: .1 };
export const defaultAppearance: AppearancePreferences = {
  interfaceTheme: "light", lightPaper: "original", darkPaper: "soft", invertAnnotations: false,
  lyricSize: lyricSizeRange.standard, solfegeSize: 1,
};
const prefix = "same-page:appearance:";
export const appearanceOwnerKey = "same-page:appearance-owner";
const listeners = new Set<() => void>();
const cache = new Map<string, { raw: string | null; value: AppearancePreferences }>();
const volatile = new Map<string, AppearancePreferences>();

function parseXmlSolfegePart(part: unknown): AppearancePreferences["xmlSolfegePart"] {
  if (part === "voices" || part === "exclude-instruments") return "exclude-instruments";
  if (!part || typeof part !== "object" || !("id" in part) || typeof part.id !== "number"
    || !Number.isSafeInteger(part.id) || part.id < 0 || !("name" in part)
    || (part.name !== null && typeof part.name !== "string")) return;
  return { id: part.id, name: part.name, source: "source" in part && typeof part.source === "string" ? part.source : undefined };
}

export function parseAppearance(raw: string | null): AppearancePreferences {
  try {
    const value = JSON.parse(raw ?? "null");
    if (!value || typeof value !== "object") return defaultAppearance;
    const xmlSolfegePart = parseXmlSolfegePart(value.xmlSolfegePart);
    const xmlSolfegeFormat = value.xmlSolfegeFormat === "uppercase" ? "syllables" : value.xmlSolfegeFormat;
    const paper = (candidate: unknown, fallback: PaperTheme): PaperTheme =>
      candidate === "original" || candidate === "soft" || candidate === "inverted" ? candidate : fallback;
    return {
      interfaceTheme: value.interfaceTheme === "system" || value.interfaceTheme === "light" || value.interfaceTheme === "dark"
        ? value.interfaceTheme : defaultAppearance.interfaceTheme,
      lightPaper: paper(value.lightPaper, "original"), darkPaper: paper(value.darkPaper, "soft"),
      invertAnnotations: value.invertAnnotations === true,
      lyricSize: typeof value.lyricSize === 'number' && Number.isFinite(value.lyricSize)
        && value.lyricSize >= lyricSizeRange.min && value.lyricSize <= lyricSizeRange.max
        ? Math.round(value.lyricSize * 2) / 2 : lyricSizeRange.standard,
      solfegeSize: typeof value.solfegeSize === 'number' && value.solfegeSize >= solfegeSizeRange.minValue && value.solfegeSize <= solfegeSizeRange.maxValue
        ? Math.round(value.solfegeSize * 10) / 10 : 1,
      ...(value.xmlSolfegeMode === "hybrid" || value.xmlSolfegeMode === "annotation" ? { xmlSolfegeMode: value.xmlSolfegeMode } : {}),
      ...(xmlSolfegeFormat === "number" || xmlSolfegeFormat === "syllables" || xmlSolfegeFormat === "lowercase" ? { xmlSolfegeFormat } : {}),
      ...(value.xmlSolfegeCoverage === "complete" || value.xmlSolfegeCoverage === "focused" ? { xmlSolfegeCoverage: value.xmlSolfegeCoverage } : {}),
      ...(xmlSolfegePart && { xmlSolfegePart }),
    };
  } catch { return defaultAppearance; }
}
export function readAppearance(owner: string): AppearancePreferences {
  if (volatile.has(owner)) return volatile.get(owner)!;
  let raw: string | null = null;
  try { raw = localStorage.getItem(prefix + owner); } catch { /* Display works without browser storage. */ }
  const saved = cache.get(owner);
  if (saved && saved.raw === raw) return saved.value;
  const value = parseAppearance(raw); cache.set(owner, { raw, value }); return value;
}
export function saveAppearance(owner: string, value: AppearancePreferences): boolean {
  let saved = true;
  try { localStorage.setItem(prefix + owner, JSON.stringify(value)); volatile.delete(owner); }
  catch { volatile.set(owner, value); saved = false; }
  listeners.forEach(listener => listener());
  return saved;
}
export function subscribeAppearance(listener: () => void) {
  listeners.add(listener);
  const storage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(prefix)) {
      if (event.key === null) volatile.clear(); else volatile.delete(event.key.slice(prefix.length));
      listener();
    }
  };
  window.addEventListener("storage", storage);
  return () => { listeners.delete(listener); window.removeEventListener("storage", storage); };
}
export function clearUserAppearance(userId: string) {
  for (const owner of [`user:${userId}`, `experience:${userId}`]) {
    localStorage.removeItem(prefix + owner); volatile.delete(owner); cache.delete(owner);
  }
  localStorage.removeItem(appearanceOwnerKey);
  listeners.forEach(listener => listener());
}
