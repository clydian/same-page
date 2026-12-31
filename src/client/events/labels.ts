import type messages from "../../i18n/messages/zh-Hans/events.json";
import { useAppLocale } from "../../i18n";
const labels = import.meta.glob<typeof messages>("../../i18n/messages/*/events.json", { eager: true, import: "default" });
export function useLabels() {
  const { locale } = useAppLocale();
  return labels[`../../i18n/messages/${locale}/events.json`];
}
