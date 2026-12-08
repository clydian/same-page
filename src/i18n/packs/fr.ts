import type { AbstractIntlMessages } from "use-intl/core";

export default import.meta.glob<AbstractIntlMessages>(
  "/src/i18n/messages/fr/{common,entry,glossary,language,library,practice,reader,system}.json",
  { eager: true, import: "default" },
);
