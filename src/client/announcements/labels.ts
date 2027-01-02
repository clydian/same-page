import type messages from "../../i18n/messages/zh-Hans/announcements.json";
import { useAppLocale } from "../../i18n";
const labels = import.meta.glob<typeof messages>("../../i18n/messages/*/announcements.json", {
  eager: true,
  import: "default",
});
export function useAnnouncementLabels() {
  const { locale } = useAppLocale();
  return labels[`../../i18n/messages/${locale}/announcements.json`];
}
