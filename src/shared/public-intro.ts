import { z } from "zod";

const text = z.string().trim().min(1).max(2000);
const alt = z.string().max(2000);
const image = z.string().regex(/^\/api\/public-intro\/v1\/media\/[a-f0-9]{64}\.webp$/);
const media = z.object({ illustration: image, animation: image });
const card = media.extend({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  title: text,
  description: text,
  alt,
});
const cards = z.array(card).min(1).max(12).refine(items => new Set(items.map(item => item.id)).size === items.length);
const intro = z.object({
  title: text,
  summary: text,
  features: text,
  overview: media.extend({ alt }),
  notes: z.object({ title: text, items: cards }),
  player: card,
  practice: z.object({ title: text, items: cards }),
});

export type ProductIntro = z.infer<typeof intro>;

export const publicIntroSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().positive(),
  source: z.string().regex(/^[a-f0-9]{40}$/),
  locales: z.record(z.string(), intro).refine(locales => Boolean(locales["zh-Hans"])),
});

const snapshotDigest = z.string().regex(/^[a-f0-9]{64}$/);
export const publicIntroPointerSchema = z.object({
  revision: z.number().int().positive(),
  source: z.string().regex(/^[a-f0-9]{40}$/),
  snapshot: snapshotDigest,
  previous: snapshotDigest.nullable(),
});

// Export only the fields and media designated for the public introduction.
export function productIntro(t: (key: string) => string, asset: (name: string) => string, locale: string): ProductIntro {
  const media = (name: string) => ({ illustration: asset(name + ".webp"), animation: asset(name + "-animation.webp") });
  const card = (id: string, key: string, name: string, hasAlt = false) =>
    ({ id, title: t(key + ".title"), description: t(key + ".description"), alt: hasAlt ? t(key + ".alt") : "", ...media(name) });
  return {
    title: t("home.title"),
    summary: t("home.summary"),
    features: t("home.features"),
    overview: {
      ...media("feature-overview"),
      alt: new Intl.ListFormat(locale).format([
        t("feature.shared.title"), t("showcase.player.title"),
        t("showcase.practice.singing.title"), t("showcase.practice.rhythm.title"),
      ]),
    },
    notes: {
      title: t("showcase.notes.title"),
      items: [
        card("shared", "feature.shared", "shared-layers"),
        card("personal", "feature.personal", "personal-layer"),
        card("replace", "feature.replace", "replace-pdf"),
        card("offline", "feature.offline", "offline-sync"),
        card("devices", "feature.devices", "every-device"),
      ],
    },
    player: card("player", "showcase.player", "player-overview", true),
    practice: {
      title: t("showcase.practice.title"),
      items: [
        card("singing", "showcase.practice.singing", "singing-practice", true),
        card("rhythm", "showcase.practice.rhythm", "rhythm-practice", true),
      ],
    },
  };
}
