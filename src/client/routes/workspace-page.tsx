import { lazy, Suspense, useCallback, useId, useLayoutEffect, useState } from "react";
import { Drum, FileMusic, Link2, Mic } from "lucide-react";
import { MechanicalMetronome, MusicLookup, PianoKeys, PitchTrace } from "../components/tool-icons";
import { Link, Navigate, useLocation, useParams } from "react-router-dom";
import { useMessages } from "../../i18n";
import { useApplicationIdentity, type ApplicationIdentity } from "../auth/application-identity";
import { IdentityNotice } from "../auth/local-entry";
import { AppHeader } from "../components/app-header";
import { BottomNavigation } from "../components/bottom-navigation";
import { PersonalSettingsLinks } from "../components/personal-settings-links";
import type { PianoLink } from "../piano/use-piano-display";
import type { DriveLibrarySnapshot } from "../score-library/drive-library";
import "./workspace-page.css";

type Page = "tools" | "mine";
const PracticeLinkDialog = lazy(() => import("../sight-singing/practice-link-dialog"));
const practiceTools = [
  { path: "sight-singing", label: "sightPractice", Icon: Mic },
  { path: "rhythm", label: "rhythmPractice", Icon: Drum },
] as const;

export default function WorkspacePage({ page, pianoLink }: { page: Page; pianoLink: PianoLink }) {
  const { choirId } = useParams();
  return page === "tools" ? <ToolsWorkspace choirId={choirId} pianoLink={pianoLink} /> : <PersonalWorkspaceRoute choirId={choirId} />;
}

function ToolsWorkspace({ choirId, pianoLink }: { choirId?: string; pianoLink: PianoLink }) {
  const t = useMessages("common");
  const practice = useMessages("practice");
  const glossary = useMessages("glossary");
  const statusId = useId();
  const { search, hash, state } = useLocation();
  const params = new URLSearchParams(search);
  const experience = params.get("experience") === "1";
  const showPractice = choirId && !experience;
  const request = params.get("share");
  const consume = request === "invalid" || request === "paste";
  const [share, setShare] = useState<"invalid" | "paste" | null>(null);
  if (consume) {
    params.delete("share");
    if (share !== request) setShare(request);
  }
  const drive = choirId ? `/choirs/${choirId}` : "";
  return <div className="app-page workspace-page" data-no-native-selection>
    <main className="page-shell workspace-main">
      <h1 className="visually-hidden">{t("tools")}</h1>
      <div className="workspace-groups">
        <div className="workspace-group-heading">
          <h2>{practice(showPractice ? "practice" : "musicTools")}</h2>
          <button type="button" className="text-button" onClick={() => setShare("paste")}>
            <Link2 size={16} aria-hidden="true" />{practice("pasteLinkAction")}
          </button>
        </div>
        {showPractice && <>
          <ul className="workspace-tools" role="list">
            {practiceTools.map(({ path, label, Icon }) => (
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
          </ul>
          <h2>{practice("musicTools")}</h2>
        </>}
        <ul className="workspace-tools" role="list">
          {showPractice && <li>
            <Link className="workspace-tool" to={`${drive}/tools/transcription`} aria-label={practice("transcription.title")} aria-describedby={statusId}>
              <FileMusic size={40} strokeWidth={1.6} aria-hidden="true" />
              <span className="workspace-tool-copy">
                <strong>{practice("transcription.title")}</strong>
                <small className="workspace-tool-trial" id={statusId}>{practice("transcription.costNote")}</small>
              </span>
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
      </div>
      {/* Consume the request before the dialog adds its Back checkpoint. */}
      {consume ? <Navigate replace to={{ search: params.toString(), hash }} state={state} /> : share && <Suspense fallback={null}>
        <PracticeLinkDialog invalid={share === "invalid"} onClose={() => setShare(null)} />
      </Suspense>}
    </main>
    <BottomNavigation choirId={choirId} active="tools" />
  </div>;
}

type Access = DriveLibrarySnapshot["access"];
type DriveProps = { choirId: string; identity: ApplicationIdentity };

// Suspend only the subscription. Replacing the settings tree when the module
// arrives would lose focus, interrupt taps and restart the admin session check.
const DriveAccess = lazy(async () => {
  const { useWorkspaceDriveAccess } = await import("../score-library/use-drive-library");
  return { default: function DriveAccessSubscription({ choirId, identity, onChange }: DriveProps & { onChange(access: Access): void }) {
    const access = useWorkspaceDriveAccess(choirId, identity);
    useLayoutEffect(() => onChange(access), [access, onChange]);
    return null;
  } };
});

function PersonalWorkspaceRoute({ choirId }: { choirId?: string }) {
  const identity = useApplicationIdentity();
  return choirId ? <DrivePersonalWorkspace key={choirId} choirId={choirId} identity={identity} />
    : <PersonalWorkspace identity={identity} />;
}

function DrivePersonalWorkspace(props: DriveProps) {
  const owner = props.identity.localUserId;
  const [snapshot, setSnapshot] = useState<{ owner: typeof owner; access: Access }>();
  const onChange = useCallback((access: Access) => setSnapshot({ owner, access }), [owner]);
  return <>
    <Suspense fallback={null}><DriveAccess key={owner ?? undefined} {...props} onChange={onChange} /></Suspense>
    <PersonalWorkspace {...props} access={snapshot?.owner === owner ? snapshot?.access : undefined} />
  </>;
}

function PersonalWorkspace({ identity, choirId, access }: {
  identity: ApplicationIdentity; choirId?: string; access?: Access;
}) {
  const t = useMessages("common");
  const { search } = useLocation();
  const opened = access?.kind === "opened" ? access : undefined;
  const experience = opened?.choir.isPreviewEntry === true || new URLSearchParams(search).get("experience") === "1";
  return <div className="app-page workspace-page" data-no-native-selection>
    {!choirId && <AppHeader />}
    <main className="page-shell workspace-main">
      <h1 className="visually-hidden">{t("mine")}</h1>
      <IdentityNotice identity={identity} />
      <PersonalSettingsLinks identity={identity} choirId={choirId} experience={experience}
        drive={choirId && opened ? { choirId, canManageIdentity: Boolean(opened.isMember || opened.rememberedMembership) } : undefined} />
    </main>
    <BottomNavigation choirId={choirId} active="mine" />
  </div>;
}
