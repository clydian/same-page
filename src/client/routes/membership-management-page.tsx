import { SettingsPreview } from "../drives/drive-info-preview";
import { useAppLocale, useMessages } from "../../i18n";
import type { PermissionLayer as Layer } from "../drives/read-drive-members";
import { permissionGroups, permissionLayerName, permissionMessageKeys } from "../settings/permission-messages";
import type { MemberProps } from "./drive-management-route";
import { useUnsavedChanges } from "../settings/use-unsaved-changes";
import { SettingsFeedback } from "../settings/settings-feedback";
import { useSettingsMutation } from "../settings/settings-mutation";
import { settingsError } from "../settings/settings-error";
import { PermissionMatrix } from "../settings/permission-matrix";
import { ConfirmDialog, type Confirmation } from "../settings/confirm-dialog";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "react-aria-components";
import { useLocation, useSearchParams } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { useAppNavigation } from "../navigation/navigation-context";
import { useCompactLayout } from "../platform/use-compact-layout";
import { managedMembershipsSchema } from "../../shared/lifecycle";
import { allPermissions, isDelegated, includesLayer, type PermissionSet } from "../../shared/member-permissions";
import { diagnosticFetch } from "../diagnostics/diagnostics";

type State = ReturnType<typeof managedMembershipsSchema.parse>;
type Member = State["memberships"][number];
export default function MembershipManagementPage({ choirId, resource, preview, setDetail }: MemberProps) {
  const t = useMessages("library");
  const compact = useCompactLayout();
  const navigation = useAppNavigation();
  const { pathname, state: routeState } = useLocation();
  const [params, setParams] = useSearchParams();
  const memberId = params.get("member");
  const previousMember = useRef<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const detailPane = useRef<HTMLElement>(null);
  const [query, setQuery] = useState("");
  const [showRemoved, setShowRemoved] = useState(false);
  const [view, setView] = useState<"member" | "permission">("member");
  const [permission, setPermission] = useState("uploadFiles");
  const [editingMember, setEditingMember] = useState("");
  const [drafts, setDrafts] = useState<Record<string, { operations: PermissionSet; management: PermissionSet }>>({});
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const state = resource.data?.next ?? null;
  const layers = resource.data?.layers ?? [];
  const loading = resource.request === "pending";
  const mutation = useSettingsMutation({ enabled: resource.canMutate, refresh: resource.refresh, onRevoked: resource.clear });
  const { pending: busy, needsRefresh, message, refresh: reload } = mutation;
  const mutate = async (path: string, body: unknown, method = "POST", draftId?: string) =>
    await mutation.submit(
      signal => diagnosticFetch(`/api/choirs/${choirId}/${path}`, { signal, method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      { requireDriveDenialCode: true, confirmed: () => {
        if (draftId) setDrafts(current => {
          const next = { ...current }; delete next[draftId]; return next;
        });
      } },
    ) === true;
  const dirtyMembers = state?.memberships.filter(member => drafts[member.id] && !sameMemberPermissions(drafts[member.id], member)) ?? [];
  const exitDialog = useUnsavedChanges({ subject: t("membershipManagementMemberPermissions"), dirty: dirtyMembers.length > 0, saveState: mutation,
    stopWaiting: confirmation ? undefined : mutation.stopWaiting,
    discard: () => setDrafts({}),
    save: async () => {
      for (const member of dirtyMembers) {
        if (!await mutate(`memberships/${member.id}/permissions?credits=1&rehearsal=1&events=1&announcements=1`, { expectedRevision: member.revision, ...drafts[member.id] }, "PUT", member.id)) return false;
      }
      return true;
    },
  });
  const selected = state?.memberships.find(member => member.id === (view === "member" ? memberId : editingMember));
  const mobileDetail = Boolean(compact && view === "member" && selected);
  const listParams = new URLSearchParams(params);
  listParams.delete("member");
  const listPath = pathname + (listParams.size ? `?${listParams}` : "");
  const changeSelection = (id: string) => {
    if (id === memberId) return;
    const next = new URLSearchParams(listParams);
    next.set("member", id);
    navigation.afterEditing(() => setParams(next, { replace: Boolean(memberId), state: routeState, preventScrollReset: true }));
  };
  useLayoutEffect(() => {
    if (detailPane.current) detailPane.current.scrollTop = 0;
    if (mobileDetail) detailPane.current?.focus();
    else if (compact && previousMember.current) {
      const previous = previousMember.current;
      Array.from(list.current?.querySelectorAll<HTMLButtonElement>("button[data-member]") ?? [])
        .find(button => button.dataset.member === previous)?.focus();
    }
    previousMember.current = mobileDetail ? memberId : null;
  }, [compact, memberId, mobileDetail]);

  const canSeeRemoved = state?.capabilities.operations.operations.includes("removeMembers");
  const actionTitle = layerActionTitle(permission, layers, t);
  const visibleMembers = state?.memberships.filter(member => member.status === (canSeeRemoved && showRemoved ? "removed" : "active") &&
    member.displayName.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())) ?? [];
  const showDetail = mobileDetail || visibleMembers.some(member => member.id === memberId) || dirtyMembers.some(member => member.id === memberId);
  const editor = state && selected && <MemberEditor titleInHeader={mobileDetail} focus={view === "permission" ? permission : undefined} key={selected.id}
    member={selected} state={state} layers={layers} busy={mutation.blocked} draft={drafts[selected.id]}
    cancel={() => setDrafts(current => { const next = { ...current }; delete next[selected.id]; return next; })}
    onDraft={draft => setDrafts(current => ({ ...current, [selected.id]: draft }))}
    save={(operations, management) => mutate(`memberships/${selected.id}/permissions?credits=1&rehearsal=1&events=1&announcements=1`, { expectedRevision: selected.revision, operations, management }, "PUT", selected.id)}
    change={action => setConfirmation({ title: action === "restore" ? t("membershipManagementRestoreMembership") : t("membershipManagementRemoveMembers"), action: action === "restore" ? t("membershipManagementConfirmRecovery") : t("membershipManagementConfirmRemoval"), destructive: action === "remove", message: selected.displayName + " · " + t(action === "restore" ? "membershipManagementRestoreMembershipIndividualTiers" : "membershipManagementImmediatelyRevokeMemberPermissions"), onConfirm: async () => { await mutate(`memberships/${selected.id}`, { action, expectedRevision: selected.revision }); } })}
    transfer={() => {
      const former = state.memberships.find(row => row.id === state.actorId)!;
      setConfirmation({ title: t("membershipManagementTransferOwnership"), action: t("membershipManagementConfirmTransfer"), message: t("membershipManagementTransferOwnershipExplicitOperation", { displayName: selected.displayName, value2: describe(former.operations, layers, t), value3: describe(former.management, layers, t) }), onConfirm: async () => { await mutate("ownership", { membershipId: selected.id, confirm: true }); } });
    }} />;

  const title = mobileDetail ? selected?.displayName : undefined;
  useLayoutEffect(() => {
    if (title === undefined) return;
    setDetail({ title, backLabel: t("membershipBackToList"), backTo: listPath });
    return () => setDetail(undefined);
  }, [title, listPath, setDetail, t]);

  return <>
    {exitDialog}
    {!resource.data && <SettingsPreview section="memberships" preview={preview} loading={!resource.error} />}
    {resource.data && !resource.data.overview.isMember && <p className="settings-copy">{t("membershipManagementMemberListPersonalPermissions")}</p>}
    {state && view === "member" && <div className="member-directory" data-detail={mobileDetail || undefined}>
      <div className="member-directory-list" hidden={mobileDetail}>
        <div className="member-filters"><label><span className="visually-hidden">{t("membershipManagementSearchMembers")}</span>
          <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={t("membershipManagementSearchMembers")} />
        </label></div>
        <div className="member-list-actions">
          {canSeeRemoved && <Button className="text-button" onPress={() => setShowRemoved(value => !value)}>{t(showRemoved ? "membershipManagementActivityMembers" : "membershipManagementMembersRemoved")}</Button>}
          <Button className="text-button" onPress={() => setView("permission")}>{t("membershipFindByPermission")}</Button>
        </div>
        <div className="member-results">
          {visibleMembers.length ? <ul className="settings-file-list member-list" ref={list}>
            {visibleMembers.map(member => <li key={member.id}>
              <Button className="member-row" data-member={member.id} data-selected={member.id === memberId || undefined}
                aria-current={member.id === memberId || undefined} onPress={() => changeSelection(member.id)}>
                <span className="member-identity"><strong>{member.displayName}</strong><MemberIdentity member={member} actorId={state.actorId} /></span>
                <ChevronRight size={18} aria-hidden="true" />
              </Button>
            </li>)}
          </ul> : <p className="library-empty-state">{t(query.trim() ? "membershipNoSearchResults" : "membershipManagementNoMembersYet")}</p>}
          {state.capabilities.isOwner && <AuditLog choirId={choirId} revision={state.memberships.map(member => member.revision).join(":")} />}
        </div>
      </div>
      <section className="member-directory-detail" ref={detailPane} tabIndex={-1} aria-label={t("membershipManagementMemberPermissions")}>
        {showDetail && editor}
      </section>
    </div>}
    {state && view === "permission" && <>
      <Button className="text-button" onPress={() => setView("member")}>{t("membershipBackToList")}</Button>
      <div className="permission-filter"><label>{t("membershipManagementSelectPermissions")}<select value={permission} onChange={event => { setPermission(event.target.value); setEditingMember(""); }}>{permissionGroups.map(({ title, keys }) =>
        <optgroup key={title} label={t(title)}>
          {keys.map(key => <option key={key} value={key}>{t(permissionMessageKeys[key])}</option>)}
          {title === "permissionNotes" && <><option value="all-layers">{t("membershipManagementEditAllSharedLayers")}</option>
            {layers.map(layer => <option key={layer.slot} value={`layer:${layer.slot}`}>{t("permissionMatrixEdit", { name: permissionLayerName(layer, t) })}</option>)}</>}
        </optgroup>)}</select></label></div>
      <PermissionPeople title={actionTitle} members={state.memberships.filter(member => member.status === "active" && (member.isOwner || hasPermission(member.operations, permission)))} />
      <PermissionPeople title={t("membershipManagementAuthorized")} members={state.memberships.filter(member => member.status === "active" && (member.isOwner || hasPermission(member.management, permission)))} />
      {state.capabilities.isOwner || hasPermission(state.capabilities.management, permission) ? <details className="permission-edit-entry"><summary>{t("membershipManagementAdjustPermission")}</summary><label>{t("membershipManagementSelectMembers")}<select value={editingMember} onChange={event => setEditingMember(event.target.value)}><option value="">{t("membershipManagementSelectMemberAdjust")}</option>{state.memberships.filter(member => member.status === "active" && (state.capabilities.isOwner || !member.isOwner && !isDelegated(member.management) && member.id !== state.actorId)).map(member => <option key={member.id} value={member.id}>{member.displayName}</option>)}</select></label></details> : <p className="settings-copy permission-note">{t("membershipManagementPermissionNotWithinScope")}</p>}
      {editor}
    </>}
    {dirtyMembers.some(member => member.id !== selected?.id) && <p role="status">{t("memberPermissionPendingCount", { count: dirtyMembers.length })}</p>}
    <SettingsFeedback loading={false} loadError={resource.error ? settingsError(resource.error, t("membershipManagementMemberListUpdateFailed")) : null} message={message} retry={() => void reload().catch(() => undefined)} />
    {(Boolean(resource.error) || needsRefresh) && <Button className="secondary-button" isDisabled={busy || loading} onPress={() => void reload().catch(() => undefined)}>{t("membershipManagementRereadMemberList")}</Button>}
    <ConfirmDialog confirmation={confirmation} busy={busy} onClose={() => setConfirmation(null)} />
  </>;
}
function layerActionTitle(permission: string, layers: Layer[], t: ReturnType<typeof useMessages>) {
  const paused = layers.some(layer => layer.paused && permission === `layer:${layer.slot}`);
  return t(paused ? "permissionGrantedPaused" : "membershipManagementOperable");
}

function PermissionPeople({ title, members }: { title: string; members: Member[] }) {
  const t = useMessages("library");
  return <section className="permission-people" aria-label={title}><h2>{title}<span>{t("memberCount", { count: members.length })}</span></h2>{members.length ? <ul>{members.map(member => <li key={member.id}><span>{member.displayName}</span></li>)}</ul> : <p className="settings-copy">{t("membershipManagementNoMembersYet")}</p>}</section>;
}
function MemberIdentity({ member, actorId }: { member: Member; actorId: string }) {
  const t = useMessages("library");
  const labels = [member.isOwner ? t("driveManagementCloudDiskOwner") : null, member.id === actorId ? t("membershipManagement") : null,
    member.status === "removed" ? t("membershipManagementRemoved") : null].filter(Boolean);
  return labels.length > 0 && <span className="member-role">{labels.join(" · ")}</span>;
}

function permissionLabels(set: PermissionSet, layers: Layer[], t: ReturnType<typeof useMessages>, currentActions = false) {
  const labels = permissionGroups.flatMap(group => group.keys.filter(key => set.operations.includes(key)).map(key => t(permissionMessageKeys[key])));
  // Historical grants and delegation scopes do not change when editing pauses.
  if (set.sharedLayers === "all") {
    labels.push(t("membershipManagementAllSharedLayersIncluding"));
    if (currentActions) labels.push(...layers.filter(layer => layer.paused).map(layer => permissionLayerName(layer, t)));
  } else {
    for (const slot of set.sharedLayers) {
      const layer = layers.find(item => item.slot === slot);
      labels.push(layer && currentActions ? permissionLayerName(layer, t) : layer?.name ?? slot);
    }
  }
  return labels;
}

function describe(set: PermissionSet, layers: Layer[], t: ReturnType<typeof useMessages>): string {
  return permissionLabels(set, layers, t).join("、") || t("membershipManagementNone");
}

function MemberPermissionGroup({ title, set, layers, personal = false }: { title: string; set: PermissionSet; layers: Layer[]; personal?: boolean }) {
  const t = useMessages("library");
  return <section className="member-permission-group"><h3>{title}</h3>
    {!isDelegated(set) && <p>{t("membershipManagementNone")}</p>}
    {permissionGroups.map(group => {
      const labels = permissionLabels({ operations: set.operations.filter(key => group.keys.includes(key)),
        sharedLayers: group.title === "permissionNotes" ? set.sharedLayers : [] }, layers, t, personal);
      return labels.length ? <div key={group.title}><h4>{t(group.title)}</h4>
        <ul>{labels.map((label, index) => <li key={index}>{label}</li>)}</ul></div> : null;
    })}
  </section>;
}

function permissionChanges(before: PermissionSet, after: PermissionSet, layers: Layer[], t: ReturnType<typeof useMessages>) {
  const changesAll = (before.sharedLayers === "all") !== (after.sharedLayers === "all");
  function difference(a: PermissionSet, b: PermissionSet) {
    return permissionLabels({
      operations: a.operations.filter(key => !b.operations.includes(key)),
      sharedLayers: changesAll || a.sharedLayers === "all" ? [] : a.sharedLayers.filter(slot => !b.sharedLayers.includes(slot)),
    }, layers, t);
  }
  const changes = [...difference(after, before).map(label => "+ " + label), ...difference(before, after).map(label => "− " + label)];
  if (changesAll) {
    const summary = (set: PermissionSet) => describe({ operations: [], sharedLayers: set.sharedLayers }, layers, t);
    changes.push(summary(before) + " → " + summary(after));
  }
  return changes;
}

function MemberEditor({ titleInHeader, focus, member, state, layers, busy, save, change, transfer, draft, onDraft, cancel }: { titleInHeader: boolean; cancel(): void; focus?: string; draft?: { operations: PermissionSet; management: PermissionSet }; onDraft: (draft: { operations: PermissionSet; management: PermissionSet }) => void; member: Member; state: State; layers: Layer[]; busy: boolean; save: (operations: PermissionSet, management: PermissionSet) => Promise<boolean>; change: (action: "remove" | "restore") => void; transfer: () => void }) {
  const t = useMessages("library");
  const { operations, management } = draft ?? member;
  const dirty = !sameMemberPermissions({ operations, management }, member);
  const [editing, setEditing] = useState(Boolean(focus || dirty));
  const [granting, setGranting] = useState(false);
  const owner = state.capabilities.isOwner;
  const outsideScope = Boolean(focus && !owner && !hasPermission(state.capabilities.management, focus));
  const canAuthorize = !outsideScope && (owner || (isDelegated(state.capabilities.management) && !member.isOwner && !isDelegated(member.management) && member.id !== state.actorId));
  const protectedMember = Boolean(member.isOwner) || isDelegated(member.management);
  const showEditor = canAuthorize && member.status === "active" && !member.userDeleted && (editing || Boolean(focus));
  const grantMode = owner && granting;
  const changes = [
    { title: t("memberPersonal"), items: permissionChanges(member.operations, operations, layers, t) },
    { title: t("memberDelegation"), items: permissionChanges(member.management, management, layers, t) },
  ].filter(group => group.items.length);
  return <article className="lifecycle-member">
    <header className="member-detail-identity">
      {!titleInHeader && <h2>{member.displayName}</h2>}
      <MemberIdentity member={member} actorId={state.actorId} />
    </header>
    {!showEditor && !focus && <>
      <MemberPermissionGroup title={t(member.isOwner || isDelegated(member.operations) ? "memberPersonal" : "memberExtraPermissions")}
        set={member.isOwner ? allPermissions() : member.operations} layers={layers} personal />
      <MemberPermissionGroup title={t("memberDelegation")} set={member.isOwner ? allPermissions() : member.management} layers={layers} />
    </>}
    {focus && <p>{t("memberPermissionSummary", { operations: member.isOwner || hasPermission(member.operations, focus) ? layerActionTitle(focus, layers, t) : t("membershipManagementInoperable"), management: t(member.isOwner || hasPermission(member.management, focus) ? "membershipManagementAuthorizeOthers" : "membershipManagementCannotAuthorizeOthers") })}</p>}
    {!canAuthorize && <p className="settings-copy member-edit-note">{outsideScope ? t("membershipManagementPermissionNotWithinScope") : member.isOwner || isDelegated(member.management) ? t("membershipManagementOnlyCloudDiskOwner") : member.id === state.actorId ? t("membershipManagementIfCannotAuthorizeYourself") : t("membershipManagementDoNotAuthorizedManagement")}</p>}
    {member.userDeleted ? <p>{t("membershipManagementUserDeletionRecoveryPeriod")}</p> : member.status === "active" ? <>
      {showEditor ? <>
        {member.isOwner === 1 && <p>{t("membershipManagementOwnerAlwaysHasFull")}</p>}
        {owner && <div className="permission-intent">
          <Button aria-pressed={!grantMode} onPress={() => setGranting(false)}>{t("memberPersonal")}</Button>
          <Button aria-pressed={grantMode} onPress={() => setGranting(true)}>{t("memberDelegation")}</Button>
        </div>}
        <PermissionMatrix focus={focus} value={grantMode ? management : operations} granting={grantMode}
          onChange={value => onDraft(grantMode ? { operations, management: value } : { operations: value, management })}
          scope={owner ? allPermissions() : state.capabilities.management} layers={layers} disabled={busy} />
        <div className="permission-save">
          {dirty && <div role="status">{changes.map(group =>
            <div key={group.title}><b>{group.title}</b> {group.items.join(" · ")}</div>)}</div>}
          <div>
            {(!focus || dirty) && <Button className="secondary-button" isDisabled={busy} onPress={() => { cancel(); setEditing(false); setGranting(false); }}>{t(dirty ? "membershipManagementCancelModification" : "cancel")}</Button>}
            <Button className="primary-button" isDisabled={busy || !dirty} onPress={async () => {
              if (await save(operations, management)) { setEditing(false); setGranting(false); }
            }}>{t("saveMemberPermissions", { name: member.displayName })}</Button>
          </div>
        </div>
      </> : <>
        {canAuthorize && <Button className="primary-button" onPress={() => setEditing(true)}>{t("membershipManagementEditPermissions")}</Button>}
        {!member.isOwner && (owner || (!protectedMember && state.capabilities.operations.operations.includes("removeMembers"))) && <details className="member-actions"><summary>{t("membershipManagementMemberOperations")}</summary>
          <div className="settings-actions"><Button className="secondary-button destructive-link" isDisabled={busy} onPress={() => change("remove")}>{t("removeMemberAction", { name: member.displayName })}</Button>
          {owner && <Button className="secondary-button" isDisabled={busy} onPress={transfer}>{t("transferOwnershipAction", { name: member.displayName })}</Button>}</div>
        </details>}
      </>}
    </> : (owner || state.capabilities.operations.operations.includes("removeMembers")) && <Button className="secondary-button" isDisabled={busy || member.recoverable !== 1} onPress={() => change("restore")}>{t("restoreMemberAction", { name: member.displayName })}</Button>}
  </article>;
}
function AuditLog({ choirId, revision }: { choirId: string; revision: string }) {
  const { locale } = useAppLocale();
  const t = useMessages("library");
  const [entries, setEntries] = useState<Array<{ id: string; actorName: string; targetName: string; before: string; after: string; createdAt: number }>>([]);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { let active = true; void diagnosticFetch(`/api/choirs/${choirId}/permission-changes`).then(response => response.ok ? response.json() : Promise.reject()).then(data => { if (active) { setEntries(data.changes); setError(false); setLoading(false); } }).catch(() => { if (active) { setError(true); setLoading(false); } }); return () => { active = false; }; }, [choirId, revision, attempt]);
  return <details><summary>{t("membershipManagementRecentPermissionChangeRecords")}</summary>{loading ? <p role="status">{t("membershipManagementReadingPermissionRecords")}</p> : error ? <p role="alert">{t("membershipManagementFailedReadPermissionRecord")}<button onClick={() => { setLoading(true); setError(false); setAttempt(value => value + 1); }}>{t("membershipManagementReReadRecords")}</button></p> : !entries.length ? <p>{t("membershipManagementThereNoPermissionChange")}</p> : null}{!loading && !error && entries.map(entry => <article key={entry.id}><p>{entry.actorName} → {entry.targetName} · {new Date(entry.createdAt).toLocaleString(locale)}</p><p>{t("memberAuditBefore", { details: auditDescription(entry.before, t) })}</p><p>{t("memberAuditAfter", { details: auditDescription(entry.after, t) })}</p></article>)}</details>;
}
function auditDescription(json: string, t: ReturnType<typeof useMessages>): string {
  const entry = JSON.parse(json);
  return entry.ownerMembershipId ? t("membershipManagementTransferOwnership3") : t("membershipManagementOperationManagementScope", { value1: String(describe(entry.operations, [], t)), value2: String(describe(entry.management, [], t)) });
}

function hasPermission(set: PermissionSet, permission: string): boolean {
  return permission === "all-layers" ? set.sharedLayers === "all" : permission.startsWith("layer:") ? includesLayer(set, permission.slice(6)) : set.operations.some(key => key === permission);
}

function sameMemberPermissions(left: { operations: PermissionSet; management: PermissionSet }, right: { operations: PermissionSet; management: PermissionSet }) {
  const same = (a: PermissionSet, b: PermissionSet) => a.operations.length === b.operations.length && a.operations.every(operation => b.operations.includes(operation))
    && (a.sharedLayers === "all" || b.sharedLayers === "all" ? a.sharedLayers === b.sharedLayers : a.sharedLayers.length === b.sharedLayers.length && a.sharedLayers.every(slot => b.sharedLayers.includes(slot)));
  return same(left.operations, right.operations) && same(left.management, right.management);
}
