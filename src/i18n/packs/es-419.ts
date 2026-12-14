import type { AbstractIntlMessages } from "use-intl/core";

export default import.meta.glob<AbstractIntlMessages>(
  "/src/i18n/messages/es-419/{common,entry,glossary,language,library,practice,public-intro,reader,system}.json",
  { eager: true, import: "default" },
);
