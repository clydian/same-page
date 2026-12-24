import { useLiveQuery } from "dexie-react-hooks";
import { SettingsPreview, type InfoPreview } from "../drives/drive-info-preview";
import { denyDriveInfo, readDriveInfo, saveSettingsSummary } from "../drives/drive-usage-summary";
import { cachedDriveName, driveCacheOwnerKey } from "../score-library/drive-library-cache";
import { lazy, Suspense, type ReactNode } from "react";
import { useParams } from "react-router-dom";
import { DriveSettingsContent } from "../score-library/drive-settings-content";
import { diagnosticFetch, parseDiagnosticResponse } from "../diagnostics/diagnostics";
import { driveReadError, isSettingsReadDenied } from "../settings/settings-request";
import { useReadResource } from "../settings/use-read-resource";
import { useSettingsIdentity } from "../auth/application-identity";
import { NAVIGATION_FRESH_MS } from "../settings/navigation-events";
import { driveManagementSchema } from "../../shared/drive-management";

const DriveManagement = lazy(() => import("./drive-management-page"));
type Overview = ReturnType<typeof driveManagementSchema.parse>;
type Section = "info" | "admission" | "trash" | "subscription";

async function loadOverview(owner: string | null, choirId: string, signal: AbortSignal) {
  const response = await diagnosticFetch(`/api/choirs/${choirId}/management`, { signal });
  const overview = response.ok ? await parseDiagnosticResponse(response, driveManagementSchema) : null;
  const error = response.ok ? null : await driveReadError(response);
  if (owner && owner !== "guest" && (overview?.isMember === false || isSettingsReadDenied(error))) {
    void denyDriveInfo(owner, choirId, signal).catch(() => undefined);
  }
  if (!overview) throw error;
  if (owner && owner !== "guest" && overview.isMember) {
    const { guestAdmissionMode, layers } = overview;
    void saveSettingsSummary(owner, choirId, overview.name, { guestAdmissionMode, layers }, signal).catch(() => undefined);
  }
  return overview;
}

function useOverview(choirId: string, owner: string | null, ready: boolean, kind: "management" | "layer-access") {
  return useReadResource<Overview>({ owner, driveId: choirId, kind }, signal => loadOverview(owner, choirId, signal),
    undefined, kind === "management" ? NAVIGATION_FRESH_MS : 0, ready);
}

export type DriveManagementProps = {
  choirId: string; userId: string; preview?: InfoPreview; section: Section; index: boolean; resource: ReturnType<typeof useOverview>;
};

function useSettingsPreview(userId: string | null, choirId: string): InfoPreview | undefined {
  const local = useLiveQuery(() => userId ? readDriveInfo(userId, choirId).catch(() => null) : null, [userId, choirId]);
  // A live query can return its previous result while the new key is loading.
  if (!userId) return;
  const name = cachedDriveName(driveCacheOwnerKey(userId, choirId), choirId);
  if (local?.userId === userId && local.choirId === choirId) return { name: name ?? local.name, usage: local.usage, settings: local.settings };
  return name ? { name } : undefined;
}

// Start the scoped read alongside the editor chunk. The directory and back
// action are usable even if neither has arrived.
export default function DriveManagementRoute({ section, index = false }: { section: Section; index?: boolean }) {
  const { choirId = "" } = useParams();
  const { userId, ready, previewUserId } = useSettingsIdentity();
  const resource = useOverview(choirId, userId ?? "guest", ready, "management");
  const preview = useSettingsPreview(section !== "subscription" && resource.authority !== "revoked" &&
    resource.authority !== "signed-out" && resource.data?.isMember !== false ? previewUserId : null, choirId);
  const page = <DriveManagement key={`${userId ?? "guest"}:${choirId}:${index}`} choirId={choirId} userId={userId ?? "guest"} resource={resource} preview={preview} section={section} index={index} />;
  if (section === "subscription") return page;
  return <Suspense fallback={<DriveSettingsContent choirId={choirId} name={resource.data?.name ?? preview?.name} section={section} index={index} className={section === "info" ? "drive-basic-info" : undefined}>
    <SettingsPreview section={section} preview={preview} />
  </DriveSettingsContent>}>{page}</Suspense>;
}

const loadMembersPage = () => import("./membership-management-page");
const Members = lazy(loadMembersPage);
const Layers = lazy(() => import("./shared-layer-management-page"));

function SectionBoundary({ choirId, section, children, preview }: {
  choirId: string; section: "memberships" | "shared-layers"; children: ReactNode; preview?: InfoPreview;
}) {
  return <Suspense fallback={<DriveSettingsContent choirId={choirId} section={section} wideSection={section === "memberships"}>
    <SettingsPreview section={section} preview={preview} />
  </DriveSettingsContent>}>{children}</Suspense>;
}

export type LayerAccessProps = { preview?: InfoPreview; choirId: string; userId: string | null; resource: ReturnType<typeof useOverview> };

export function SharedLayerManagementPage() {
  const { choirId = "" } = useParams();
  const { userId, ready, previewUserId } = useSettingsIdentity();
  const resource = useOverview(choirId, userId, ready, "layer-access");
  const preview = useSettingsPreview(!resource.data && resource.authority !== "revoked" && resource.authority !== "signed-out" ? previewUserId : null, choirId);
  return <SectionBoundary preview={preview} choirId={choirId} section="shared-layers">
    <Layers key={`${userId ?? "guest"}:${choirId}`} choirId={choirId} userId={userId} preview={preview} resource={resource} />
  </SectionBoundary>;
}

function useMembers(choirId: string, owner: string, ready: boolean) {
  return useReadResource({ owner, driveId: choirId, kind: "memberships" }, async signal => {
    // Fetch the editor and its parser alongside the overview. Neither
    // restricted request starts until membership has been confirmed.
    const [overview, { readDriveMembers }] = await Promise.all([loadOverview(owner, choirId, signal), loadMembersPage()]);
    if (!overview.isMember) return { next: null, layers: [], overview };
    return { ...await readDriveMembers(owner, choirId, overview.name, signal), overview };
  }, undefined, 0, ready);
}

export type MemberProps = { preview?: InfoPreview; choirId: string; resource: ReturnType<typeof useMembers> };

export function MembershipManagementPage() {
  const { choirId = "" } = useParams();
  const { userId, ready, previewUserId } = useSettingsIdentity();
  const resource = useMembers(choirId, userId ?? "guest", ready);
  const preview = useSettingsPreview(!resource.data && resource.authority !== "revoked" && resource.authority !== "signed-out" ? previewUserId : null, choirId);
  return <SectionBoundary preview={preview} choirId={choirId} section="memberships">
    <Members key={`${userId ?? "guest"}:${choirId}`} choirId={choirId} preview={preview} resource={resource} />
  </SectionBoundary>;
}
