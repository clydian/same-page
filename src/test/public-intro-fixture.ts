import entry from "../i18n/messages/zh-Hans/entry.json";
import copy from "../i18n/messages/zh-Hans/public-intro.json";
import { productIntro } from "../shared/public-intro";
import { publicIntroMediaPrefix } from "../shared/public-intro-paths";

export function publicIntroResponse() {
  const read = (catalog: object, key: string) => {
    let message: unknown = catalog;
    for (const part of key.split(".")) message = (message as Record<string, unknown> | undefined)?.[part];
    return message as string | undefined;
  };
  return Response.json({ version: 1, source: "a".repeat(40), revision: 1, locales: {
    "zh-Hans": productIntro(key => read(copy, key) ?? read(entry, key)!,
      () => publicIntroMediaPrefix + "a".repeat(64) + ".webp", "zh-Hans"),
  } });
}
