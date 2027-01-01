import { LoadingStatus } from "../components/loading-status";
import { BottomNavigation } from "../components/bottom-navigation";
import { ConnectionHelp } from "../connection/connection-control";
import { useMessages } from "../../i18n";
import type { ReactNode } from "react";
import { useMatch } from "react-router-dom";
import { DriveHeader } from "./drive-header";

// Keep a pressed tab mounted while Suspense replaces the loading view.
export function DrivePage({ choirId, children }: { choirId: string; children?: ReactNode }) {
  const materials = useMatch("/choirs/:choirId/materials/*");
  return <>
    {children ?? <DriveContent choirId={choirId} />}
    <BottomNavigation choirId={choirId} active="files" parent={materials ? `/choirs/${encodeURIComponent(choirId)}` : undefined} />
  </>;
}

export function DriveContent({ choirId, choirName, header, children, connectionHelp }: {
  choirId: string; choirName?: string; header?: ReactNode; children?: ReactNode; connectionHelp?: ReactNode;
}) {
  const t = useMessages("library");
  return <div className="app-page drive-page" data-no-native-selection onContextMenu={event => {
    const target = event.target;
    // React portals also bubble here. Leave dialogs and all controls to their
    // existing handlers, including mouse/keyboard menus on file links.
    if (!(target instanceof Element) || !event.currentTarget.contains(target) ||
      target.closest('a, button, input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="menu"], [role="menuitem"]')) return;
    event.preventDefault();
  }}>
    <ConnectionHelp>{connectionHelp}</ConnectionHelp>
    {header ?? <DriveHeader loading choirId={choirId} choirName={choirName ?? t("drive")} search="" onSearch={() => {}} />}
    {children ?? <main className="page-shell file-library">
      <LoadingStatus page>{t("driveLoadingSheetMusic")}</LoadingStatus>
    </main>}
  </div>;
}
