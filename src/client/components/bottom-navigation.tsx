import { useEffect } from "react";
import { libraryRoute } from "../score-library/library-route";
import { Folder, House, UserRound } from "lucide-react";
import { useLocation } from "react-router-dom";
import { useMessages } from "../../i18n";
import { RootLink } from "../navigation/root-link";
// Load the shared icons with the shell, before the reader can preload them offline.
import { ToolsGrid } from "./tool-icons";
import "./bottom-navigation.css";

export type WorkspaceTab = "home" | "files" | "tools" | "mine";

export function BottomNavigation({ choirId, active, parent }: { choirId?: string; active?: WorkspaceTab; parent?: string }) {
  const t = useMessages("common");
  const { pathname, search, hash } = useLocation();
  // The directory may already be visible to Home before the files module
  // has ever mounted. Warm only code for a reachable sibling tab.
  useEffect(() => {
    if (choirId && active && active !== "files") void libraryRoute.preload().catch(() => undefined);
  }, [choirId, active]);
  const scope = choirId ? `/choirs/${choirId}` : "";
  const experience = new URLSearchParams(search).get("experience") === "1" ? "?experience=1" : "";
  const tabs = [
    { id: "home", to: `${scope}/drives`, label: t("home"), Icon: House },
    ...(scope ? [{ id: "files", to: scope, label: t("files"), Icon: Folder }] : []),
    { id: "tools", to: `${scope}/tools`, label: t("tools"), Icon: ToolsGrid },
    { id: "mine", to: `${scope}/mine`, label: t("mine"), Icon: UserRound },
  ];
  return <nav className="bottom-navigation" aria-label={t("mainNavigation")}>
    <div className="page-shell bottom-navigation-items">
      {tabs.map(({ id, to, label, Icon }) => <RootLink key={id} className="bottom-navigation-item" replace={active !== undefined} parent={parent}
        to={active === id ? pathname + search + hash : to + experience}
        state={id === "home" && !scope ? { workspaceHome: true } : undefined}
        aria-current={active === id ? "page" : undefined}
        onClick={event => {
          // A second tap on the current tab keeps the current history entry.
          if (active === id && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) event.preventDefault();
        }}>
        <Icon size={20} aria-hidden="true" />{label}
      </RootLink>)}
    </div>
  </nav>;
}
