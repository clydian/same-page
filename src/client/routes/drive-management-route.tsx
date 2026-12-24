import { useLiveQuery } from "dexie-react-hooks";
import { SettingsPreview, type InfoPreview } from "../drives/drive-info-preview";
import { readDriveInfo } from "../drives/drive-usage-summary";
import { cachedDriveName, driveCacheOwnerKey } from "../score-library/drive-library-cache";
import { lazy, Suspense, useState } from "react";
import { useMessages } from "../../i18n";
import { useAppNavigation } from "../navigation/navigation-context";
import { useCompactLayout } from "../platform/use-compact-layout";
import { useLocation, useParams, useSearchParams } from "react-router-dom";
import { DriveSettingsContent } from "../score-library/drive-settings-content";
import { diagnosticFetch } from "../diagnostics/diagnostics";
import { useReadResource } from "../settings/use-read-resource";
import { useSettingsIdentity } from "../auth/application-identity";
import { NAVIGATION_FRESH_MS } from "../settings/navigation-events";

const DriveManagement = lazy(() => import("./drive-management-page"));
type Section = "info" | "admission" | "trash" | "subscription";

async function loadOverview(owner: string | null, choirId: string, signal: AbortSignal) {
  // Start the network read immediately. The API parser is not needed to display local rows.
  const [response, { parseDriveOverview }] = await Promise.all([
    diagnosticFetch(`/api/choirs/${choirId}/management`, { signal }), import("../drives/read-drive-overview"),
  ]);
  return parseDriveOverview(response, owner, choirId, signal);
}

function useOverview(choirId: string, owner: string | null, ready: boolean, kind: "management" | "layer-access") {
  return useReadResource({ owner, driveId: choirId, kind }, signal => loadOverview(owner, choirId, signal),
    undefined, kind === "management" ? NAVIGATION_FRESH_MS : 0, ready);
}

export type DriveManagementProps = {
  choirId: string; userId: string; preview?: InfoPreview; section: Section; resource: ReturnType<typeof useOverview>;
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
  const page = <DriveManagement key={`${userId ?? "guest"}:${choirId}`} choirId={choirId} userId={userId ?? "guest"} resource={resource} preview={preview} section={section} />;
  if (section === "subscription") return page;
  return <DriveSettingsContent choirId={choirId} name={resource.data?.name ?? preview?.name} section={section} index={index} className={section === "info" ? "drive-basic-info" : undefined}>
    <Suspense fallback={<SettingsPreview section={section} preview={preview} />}>{page}</Suspense>
  </DriveSettingsContent>;
}

const Members = lazy(() => import("./membership-management-page"));
const Layers = lazy(() => import("./shared-layer-management-page"));

export type LayerAccessProps = { preview?: InfoPreview; choirId: string; userId: string | null; resource: ReturnType<typeof useOverview> };

export function SharedLayerManagementPage() {
  const { choirId = "" } = useParams();
  const { userId, ready, previewUserId } = useSettingsIdentity();
  const resource = useOverview(choirId, userId, ready, "layer-access");
  const preview = useSettingsPreview(!resource.data && resource.authority !== "revoked" && resource.authority !== "signed-out" ? previewUserId : null, choirId);
  return <Suspense fallback={<DriveSettingsContent choirId={choirId} name={preview?.name} section="shared-layers">
    <SettingsPreview section="shared-layers" preview={preview} />
  </DriveSettingsContent>}>
    <Layers key={`${userId ?? "guest"}:${choirId}`} choirId={choirId} userId={userId} preview={preview} resource={resource} />
  </Suspense>;
}

function useMembers(choirId: string, owner: string, ready: boolean) {
  return useReadResource({ owner, driveId: choirId, kind: "memberships" }, async signal => {
    // Fetch the editor and its parser alongside the overview. Neither
    // restricted request starts until membership has been confirmed.
    const [overview, { readDriveMembers }] = await Promise.all([
      loadOverview(owner, choirId, signal), import("../drives/read-drive-members"),
    ]);
    if (!overview.isMember) return { next: null, layers: [], overview };
    return { ...await readDriveMembers(owner, choirId, overview.name, signal), overview };
  }, undefined, 0, ready);
}

type MemberRouteProps = { preview?: InfoPreview; choirId: string; resource: ReturnType<typeof useMembers> };

export function MembershipManagementPage() {
  const { choirId = "" } = useParams();
  const { userId, ready, previewUserId } = useSettingsIdentity();
  const resource = useMembers(choirId, userId ?? "guest", ready);
  const preview = useSettingsPreview(!resource.data && resource.authority !== "revoked" && resource.authority !== "signed-out" ? previewUserId : null, choirId);
  return <MemberSettings key={`${userId ?? "guest"}:${choirId}`} choirId={choirId} preview={preview} resource={resource} />;
}

function useMemberNavigation(resource: MemberRouteProps["resource"]) {
  const t = useMessages("library");
  const compact = useCompactLayout();
  const navigation = useAppNavigation();
  const { pathname, state: routeState } = useLocation();
  const [params, setParams] = useSearchParams();
  const memberId = params.get("member");
  const [view, setView] = useState<"member" | "permission">("member");
  const listParams = new URLSearchParams(params);
  listParams.delete("member");
  const listPath = pathname + (listParams.size ? `?${listParams}` : "");
  const changeSelection = (id: string) => {
    if (id === memberId) return;
    const next = new URLSearchParams(listParams);
    next.set("member", id);
    navigation.afterEditing(() => setParams(next, { replace: Boolean(memberId), state: routeState, preventScrollReset: true }));
  };
  const member = resource.data?.next?.memberships.find(row => row.id === memberId);
  const detail = compact && view === "member" && member ? {
    title: member.displayName, backLabel: t("membershipBackToList"), onBack: () => navigation.back(listPath, "parent", routeState),
  } : undefined;
  return { compact, memberId, member, view, setView, changeSelection, detail };
}

export type MemberProps = MemberRouteProps & { navigation: ReturnType<typeof useMemberNavigation> };

function MemberSettings({ choirId, resource, preview }: MemberRouteProps) {
  const navigation = useMemberNavigation(resource);
  return <DriveSettingsContent choirId={choirId} name={resource.data?.overview.name ?? preview?.name} section="memberships" className="lifecycle-page" wideSection detail={navigation.detail}>
    <Suspense fallback={<SettingsPreview section="memberships" preview={preview} />}>
      <Members choirId={choirId} preview={preview} resource={resource} navigation={navigation} />
    </Suspense>
  </DriveSettingsContent>;
}
