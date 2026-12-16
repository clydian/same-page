import { useId, useState } from "react";
import { createLucideIcon, Drum, FileMusic, Mic } from "lucide-react";
import { Link, useLocation, useParams } from "react-router-dom";
import { useMessages } from "../../i18n";
import { presentationSessionId, useApplicationIdentity, type ApplicationIdentity } from "../auth/application-identity";
import { IdentityNotice } from "../auth/local-entry";
import { AppHeader } from "../components/app-header";
import { BottomNavigation } from "../components/bottom-navigation";
import { PersonalSettingsLinks } from "../components/personal-settings-links";
import type { PianoLink } from "../piano/use-piano-display";
import type { DriveLibrarySnapshot } from "../score-library/drive-library";
import { driveCacheOwnerKey } from "../score-library/drive-library-cache";
import { useDriveLibraryResource } from "../score-library/use-drive-library";
import "./workspace-page.css";

type Page = "tools" | "mine";
const practiceTools = [
  { path: "sight-singing", label: "sightPractice", Icon: Mic },
  { path: "rhythm", label: "rhythmPractice", Icon: Drum },
] as const;
const PitchTrace = createLucideIcon("pitch-trace", [
  ["path", { d: "M3 6h18M3 12h18M3 18h18", opacity: .35, strokeDasharray: "2 2.5", key: "guides" }],
  ["path", { d: "M3 16c2.3 0 2.8-5.5 5.1-5.5 2.1 0 2.5 3.5 4.5 3.5 2.3 0 2.8-6.5 5-6.5 1.5 0 2.1 1.4 3.4 1.4", key: "trace" }],
]);
const MechanicalMetronome = createLucideIcon("mechanical-metronome", [
  ["path", { d: "M8.5 3h7l4.3 18H4.2ZM3 21h18", key: "case" }],
  ["path", { d: "m11 17 3.6-9.7m-2.8 2.9 3.7 1.4", key: "pendulum" }],
]);
const MusicLookup = createLucideIcon("music-lookup", [
  ["circle", { cx: 10.5, cy: 10.5, r: 8, key: "lens" }],
  ["path", { d: "M16 16l5.5 5.5", key: "handle" }],
  ["circle", { cx: 9, cy: 12.5, r: 2, key: "notehead" }],
  ["path", { d: "M11 12.5v-6l3 2", key: "stem" }],
]);
const PianoKeys = createLucideIcon("piano-keys", [
  ["rect", { x: 3, y: 3, width: 18, height: 18, rx: 2, key: "keys" }],
  ["path", { d: "M9 13v8M15 13v8", key: "dividers" }],
  ["path", { d: "M8 3v10h2V3M14 3v10h2V3", fill: "currentColor", key: "black-keys" }],
]);

export default function WorkspacePage({ page, pianoLink }: { page: Page; pianoLink: PianoLink }) {
  const { choirId } = useParams();
  return page === "tools" ? <ToolsWorkspace choirId={choirId} pianoLink={pianoLink} /> : <PersonalWorkspaceRoute choirId={choirId} />;
}

function ToolsWorkspace({ choirId, pianoLink }: { choirId?: string; pianoLink: PianoLink }) {
  const t = useMessages("common");
  const practice = useMessages("practice");
  const glossary = useMessages("glossary");
  const statusId = useId();
  const { search } = useLocation();
  const experience = new URLSearchParams(search).get("experience") === "1";
  const drive = choirId ? `/choirs/${choirId}` : "";
  return <div className="app-page workspace-page" data-no-native-selection>
    <main className="page-shell workspace-main">
      <h1 className="visually-hidden">{t("tools")}</h1>
      <ul className="workspace-tools" role="list">
        {choirId && !experience && practiceTools.map(({ path, label, Icon }) => (
          <li key={path}>
            <Link className="workspace-tool" to={`${drive}/${path}`} aria-label={practice(label)} aria-describedby={`${statusId}-${path}`}>
              <Icon size={40} strokeWidth={1.6} aria-hidden="true" />
              <span className="workspace-tool-copy">
                <strong>{practice(label)}</strong>
                <small className="workspace-tool-trial" id={`${statusId}-${path}`}>{practice("practiceTrial")}</small>
              </span>
            </Link>
          </li>
        ))}
        {choirId && !experience && <li>
          <Link className="workspace-tool" to={`${drive}/tools/transcription`}>
            <FileMusic size={40} strokeWidth={1.6} aria-hidden="true" />
            <strong>{practice("transcription.title")}</strong>
          </Link>
        </li>}
        <li><Link className="workspace-tool" to={`${drive}/tools/pitch-monitor${experience ? "?experience=1" : ""}`}>
          <PitchTrace size={40} strokeWidth={1.6} aria-hidden="true" />
          <strong>{practice("pitchMonitor.title")}</strong>
        </Link></li>
        <li><Link className="workspace-tool" to={`${drive}/tools/metronome${experience ? "?experience=1" : ""}`}>
          <MechanicalMetronome size={40} strokeWidth={1.6} aria-hidden="true" />
          <strong>{practice("metronome")}</strong>
        </Link></li>
        <li><Link className="workspace-tool" to={`${drive}/tools/music-glossary${experience ? "?experience=1" : ""}`}>
          <MusicLookup size={40} strokeWidth={1.6} aria-hidden="true" />
          <strong>{glossary("title")}</strong>
        </Link></li>
        <li><Link className="workspace-tool" {...pianoLink} to={`${drive}/tools/piano${experience ? "?experience=1" : ""}`}>
          <PianoKeys size={40} strokeWidth={1.6} aria-hidden="true" />
          <strong>{practice("piano.title")}</strong>
        </Link></li>
      </ul>
    </main>
    <BottomNavigation choirId={choirId} active="tools" />
  </div>;
}

function PersonalWorkspaceRoute({ choirId }: { choirId?: string }) {
  const identity = useApplicationIdentity();
  return choirId ? <DrivePersonalWorkspace key={JSON.stringify([identity.localUserId, choirId])} choirId={choirId} identity={identity} />
    : <PersonalWorkspace identity={identity} />;
}

function DrivePersonalWorkspace({ choirId, identity }: { choirId: string; identity: ApplicationIdentity }) {
  const { localUserId, authenticatedUserId, onlineState, restoring } = identity;
  const [previousSession, setPreviousSession] = useState(identity.authenticatedSessionId);
  const sessionId = presentationSessionId(identity, previousSession);
  if (previousSession !== sessionId) setPreviousSession(sessionId);
  const { snapshot: { access } } = useDriveLibraryResource(
    driveCacheOwnerKey(localUserId, choirId), choirId, Boolean(authenticatedUserId),
    !restoring && (Boolean(localUserId) || onlineState !== "checking"), sessionId,
  );
  return <PersonalWorkspace identity={identity} choirId={choirId} access={access} />;
}

function PersonalWorkspace({ identity, choirId, access }: {
  identity: ApplicationIdentity; choirId?: string; access?: DriveLibrarySnapshot["access"];
}) {
  const t = useMessages("common");
  const { search } = useLocation();
  const opened = access?.kind === "opened" ? access : undefined;
  const experience = opened?.choir.isPreviewEntry === true || new URLSearchParams(search).get("experience") === "1";
  return <div className="app-page workspace-page" data-no-native-selection>
    {!choirId && <AppHeader />}
    <main className="page-shell workspace-main">
      <h1 className="visually-hidden">{t("mine")}</h1>
      <IdentityNotice identity={identity} showConnectionIssue={false} />
      <PersonalSettingsLinks identity={identity} choirId={choirId} experience={experience}
        drive={choirId && opened ? { choirId, canManageIdentity: Boolean(opened.isMember || opened.rememberedMembership) } : undefined} />
    </main>
    <BottomNavigation choirId={choirId} active="mine" />
  </div>;
}
