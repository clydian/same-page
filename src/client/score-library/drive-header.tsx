import { useMessages } from "../../i18n";
import type { MouseEvent, ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { Form, Input, TextField } from "react-aria-components";
import { RootLink } from "../navigation/root-link";
import { ScoreSortControl } from "./library-sort-control";
import "./library-ux.css";
import "../materials/drive-sections.css";

function preventReselect(event: MouseEvent<HTMLAnchorElement>) {
  if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) event.preventDefault();
}

export function DriveHeader({ choirId, choirName, search, onSearch, loading = false,
  sortControl, showMaterials = false, section = "scores",
}: {
  choirId: string; choirName: string; search: string;
  onSearch: (value: string) => void;
  loading?: boolean; showMaterials?: boolean; section?: "scores" | "materials";
  sortControl?: ReactNode;
}) {
  const t = useMessages("library");
  const { pathname, state } = useLocation();
  const drive = `/choirs/${encodeURIComponent(choirId)}`;
  const materials = `${drive}/materials`;
  const previousMaterials = state?.materialsPath;
  const materialsPath = typeof previousMaterials === "string" &&
    (previousMaterials === materials || previousMaterials.startsWith(`${materials}/`)) ? previousMaterials : materials;
  return <header className="drive-header">
    <h1 className="drive-name" title={choirName}>{choirName}</h1>
    {showMaterials && <nav className="drive-sections" aria-label={t("materials.sections")}>
      <RootLink to={drive} parent={section === "materials" ? drive : undefined} state={section === "materials" ? { materialsPath: pathname } : state}
        aria-current={section === "scores" ? "page" : undefined} onClick={section === "scores" ? preventReselect : undefined}>{t("score")}</RootLink>
      <Link to={section === "materials" ? pathname : materialsPath}
        aria-current={section === "materials" ? "page" : undefined} onClick={section === "materials" ? preventReselect : undefined}>{t("materials.title")}</Link>
    </nav>}
    <div className="drive-library-controls">
      {sortControl ?? <ScoreSortControl view={{ sort: "name" }} disabled onSort={() => {}} onDirection={() => {}} />}
      <Form className="library-search drive-search" role="search" onSubmit={event => event.preventDefault()}>
        <TextField isDisabled={loading} value={search} onChange={onSearch} aria-label={section === "materials" ? t("materials.search") : t("driveHeaderSearchMusicScores", { choirName: String(choirName) })}>
          <Input type="search" placeholder={t(section === "materials" ? "materials.search" : "driveHeaderSearchSheetMusic")} />
        </TextField>
      </Form>
    </div>
  </header>;
}
