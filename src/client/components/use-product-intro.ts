import { useAppLocale, useMessages } from "../../i18n";
import { productIntro } from "../../shared/public-intro";

const assets = import.meta.glob<string>([
  "../assets/home/*.webp",
  "!../assets/home/{choir-devices,degrees,loop}.webp",
], { eager: true, query: "?url", import: "default" });

export function useProductIntro() {
  const { locale } = useAppLocale();
  const intro = useMessages("public-intro");
  const entry = useMessages("entry");
  return productIntro(key => intro.has(key) ? intro(key) : entry(key), name => assets[`../assets/home/${name}`], locale);
}
