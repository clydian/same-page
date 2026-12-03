import { useMessages } from "../../i18n";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { Button, Heading } from "react-aria-components";

export function LibraryDialogHeading({
  title,
  close,
  actions,
}: {
  title: string;
  close: () => void;
  actions?: ReactNode;
}) {
  const t = useMessages("library");
  const closeButton = <Button className="icon-button" aria-label={t("close")} onPress={close}>
    <X size={20} aria-hidden="true" />
  </Button>;
  return (
    <div className="dialog-heading">
      <div className={actions ? "library-dialog-heading-copy" : undefined}>
        <p className="dialog-eyebrow">合谱 · Same Page</p>
        <Heading slot="title">{title}</Heading>
      </div>
      {actions ? <div className="library-dialog-heading-actions">{actions}{closeButton}</div> : closeButton}
    </div>
  );
}
