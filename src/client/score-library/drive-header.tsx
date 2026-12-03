import { useMessages } from "../../i18n";
import { useId, type MouseEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { Settings } from "lucide-react";
import { Form, Input, TextField } from "react-aria-components";
import { DriveSwitcher } from "./drive-switcher";
import { LibrarySortControl } from "./library-sort-control";
import "../materials/drive-sections.css";
import type { LibrarySort, LibrarySortDirection, LibraryView } from "./library-view-state";

function preventReselect(event: MouseEvent<HTMLAnchorElement>) {
  if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) event.preventDefault();
}

export function DriveHeader({ choirId, choirName, userId, search, onSearch,
  localOnly = false, loading = false,
  view = { sort: "name" }, onSort, onDirection, showMaterials = false, section = "scores",
}: {
  choirId: string; choirName: string; userId?: string; search: string;
  onSearch: (value: string) => void;
  loading?: boolean; localOnly?: boolean; showMaterials?: boolean; section?: "scores" | "materials";
  view?: Pick<LibraryView, "sort" | "sortDirections">;
  onSort?: (value: LibrarySort) => void; onDirection?: (value: LibrarySortDirection) => void;
}) {
  const t = useMessages("library");
  const settingsHint = useId();
  const { pathname, state } = useLocation();
  const drive = `/choirs/${encodeURIComponent(choirId)}`;
  const materials = `${drive}/materials`;
  const previousMaterials = state?.materialsPath;
  const materialsPath = typeof previousMaterials === "string" &&
    (previousMaterials === materials || previousMaterials.startsWith(`${materials}/`)) ? previousMaterials : materials;
  return <header className="drive-header">
    <div className="drive-context-row">
      <h1 aria-label={choirName}><DriveSwitcher key={`${userId ?? "guest"}:${choirId}`} choirId={choirId} choirName={choirName} userId={userId} localOnly={localOnly} loading={loading} /></h1>
      <span className="drive-settings-control"><Link className="icon-button drive-settings-entry" to={`/choirs/${choirId}/settings`} aria-label={t("driveSettings")} aria-describedby={settingsHint} aria-disabled={loading || localOnly || undefined} onClick={event => { if (loading || localOnly) event.preventDefault(); }}>
        <Settings size={20} aria-hidden="true" />
      </Link><span id={settingsHint} role="tooltip" className="drive-settings-hint">{localOnly ? t("driveHeaderUseCloudDiskSettings") : t("driveSettings")}</span></span>
    </div>
    {showMaterials && <nav className="drive-sections" aria-label={t("materials.sections")}>
      <Link to={drive} state={section === "materials" ? { materialsPath: pathname } : state}
        aria-current={section === "scores" ? "page" : undefined} onClick={section === "scores" ? preventReselect : undefined}>{t("score")}</Link>
      <Link to={section === "materials" ? pathname : materialsPath}
        aria-current={section === "materials" ? "page" : undefined} onClick={section === "materials" ? preventReselect : undefined}>{t("materials.title")}</Link>
    </nav>}
    <div className="drive-library-controls">
      <Form className="library-search drive-search" role="search" onSubmit={event => event.preventDefault()}>
        <TextField isDisabled={loading} value={search} onChange={onSearch} aria-label={section === "materials" ? t("materials.search") : t("driveHeaderSearchMusicScores", { choirName: String(choirName) })}>
          <Input type="search" placeholder={t(section === "materials" ? "materials.search" : "driveHeaderSearchSheetMusic")} />
        </TextField>
      </Form>
      {section === "scores" && <LibrarySortControl view={view} disabled={loading} onSort={onSort ?? (() => {})} onDirection={onDirection ?? (() => {})} />}
    </div>
  </header>;
}
