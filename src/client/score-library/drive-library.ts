import { getCurrentLocale, getMessages } from "../../i18n";
import { NAVIGATION_FRESH_MS, notifyDriveAccessRevoked, onDriveChange } from "../settings/navigation-events";
import { revokeDriveReadResources, type ReadState } from "../settings/read-resource";
import { localDatabase } from "../platform/local-database";
import { membershipEpoch, watchDriveRevocation } from "../platform/membership-epoch";
import { liveQuery } from "dexie";
import { readRetainedScores } from "../offline/retained-scores";
import { captureLocalWorkspaceSession, createLocalWorkspace, currentLocalOwnerKey, experienceOwnerKey, authenticatedLocalOwnerKey, LocalWorkspaceOwnerChangedError, type LocalWorkspace } from "../platform/local-workspace";
import { clearLocalDriveMaterials, readLocalDriveDirectories, rememberLocalDriveDirectory, rememberDriveAccessRevoked, renameLocalDriveDirectory, recordLocalDriveScoreChange } from "./local-drive-directory";
import { noCapabilities, hasManagement } from "../../shared/drive-permissions";
import type { ScoreAttachment } from "../../shared/attachments";
import { scoreFileNameSchema, type ScoreSummary } from "../../shared/scores";
import {
  captureDriveLibraryOwner, invalidateDriveLibrary, prepareDriveLibraryReturn,
  readDriveLibrary, readDriveSummary, rememberDriveLibrary,
  type DriveCacheOwnerKey,
} from "./drive-library-cache";
import { readLibraryView, rememberLibraryView, selectLibraryScores, librarySortDirection, type LibrarySort, type LibrarySortDirection, type LibraryView } from "./library-view-state";
import { driveLibraryTransport, type DriveLibraryAccess, type DriveLibraryTransport } from "./drive-library-transport";
import { applyScoreFileChange, type ScoreFileChange } from "./score-file-change";

export interface DriveLibrarySnapshot {
  reading: Pick<ReadState<never>, "request" | "authority">;
  access: DriveLibraryAccess;
  view: Pick<LibraryView, "search" | "sort" | "sortDirections">;
  scores: ScoreSummary[];
  refreshMessage: string | null;
  joinMessage: string | null;
  joining: boolean;
}

function viewControls(view: LibraryView): DriveLibrarySnapshot["view"] {
  return { search: view.search, sort: view.sort, ...(view.sortDirections ? { sortDirections: view.sortDirections } : {}) };
}

type OpenedAccess = Extract<DriveLibraryAccess, { kind: "opened" }>;

function localAccess(access: OpenedAccess): OpenedAccess {
  return { ...access, local: true, isMember: false, rememberedMembership: access.isMember || access.rememberedMembership,
    rememberedCapabilities: access.local ? access.rememberedCapabilities : access.result.permissions.capabilities,
    managementVisible: access.managementVisible || hasManagement(access.result.permissions.capabilities),
    result: { ...access.result, permissions: { capabilities: noCapabilities() } },
  };
}

const refreshFailed = "driveLibraryScoreListCannotUpdated";

// One lifetime owns local/remote directory ordering, persistence, authority and view.
// The React adapter only supplies browser events and committed-list scrolling.
export class DriveLibrary {
  private stopMembershipWatch?: () => void;
  private retainedSubscription: { unsubscribe(): void } | null = null;
  private authenticated = false;
  private confirmedAt = -Infinity;
  private stopObserving: (() => void) | null = null;
  setAuthenticated(value: boolean) {
    if (this.authenticated === value) return;
    this.authenticated = value;
    if (!value) {
      invalidateDriveLibrary(this.ownerKey, this.choirId);
      this.confirmedAt = -Infinity;
      if (this.snapshot.access.kind === "opened") this.publish({ access: localAccess(this.snapshot.access), reading: { request: "idle", authority: "unconfirmed" } });
    }
    if (this.active) void this.changed();
  }
  private snapshot: DriveLibrarySnapshot;
  private view: LibraryView;
  private listeners = new Set<() => void>();
  private active = false;
  private lifetimeController = new AbortController();
  private ownerSignal = AbortSignal.abort();
  private request: { controller: AbortController; done: Promise<void>; allowAdmission: boolean; requirePersistence: boolean } | null = null;
  private joinController: AbortController | null = null;
  private restorePending = true;
  private localController: AbortController | null = null;
  private workspace: Promise<LocalWorkspace | null> = Promise.resolve(null);

  constructor(
    private ownerKey: DriveCacheOwnerKey,
    private choirId: string,
    private transport: DriveLibraryTransport = driveLibraryTransport(choirId),
  ) {
    this.view = readLibraryView(ownerKey, choirId);
    this.snapshot = {
      reading: { request: "idle", authority: "unconfirmed" },
      access: { kind: "loading" }, view: viewControls(this.view), scores: [],
      refreshMessage: null, joinMessage: null, joining: false,
    };
  }

  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private captureWorkspace() {
    // Read the current fence only. A retry must never activate a departed owner.
    return this.ownerKey.startsWith("user:")
      ? captureLocalWorkspaceSession(createLocalWorkspace(authenticatedLocalOwnerKey(this.ownerKey.slice(5)), this.choirId, "")).catch(() => null)
      : currentLocalOwnerKey().then(owner => owner?.startsWith("guest:") ? captureLocalWorkspaceSession(createLocalWorkspace(owner, this.choirId, "")) : null).catch(() => null);
  }

  start = () => {
    if (this.active) return;
    this.active = true;
    this.view = readLibraryView(this.ownerKey, this.choirId);
    this.restorePending = true;
    this.lifetimeController = new AbortController();
    this.ownerSignal = AbortSignal.any([captureDriveLibraryOwner(this.ownerKey), this.lifetimeController.signal]);
    this.workspace = this.captureWorkspace();
    if (this.ownerKey.startsWith("user:")) {
      const signal = this.ownerSignal;
      this.stopMembershipWatch = watchDriveRevocation(this.ownerKey, this.choirId, () => {
        const access = this.snapshot.access;
        if (signal.aborted || access.kind !== "opened" || access.retained) return;
        this.localController?.abort();
        this.withdrawMembership();
        void this.workspace.then(scope => {
          if (!signal.aborted) this.watchRetained(scope, signal);
        });
      });
    }
    this.stopObserving = onDriveChange(impact => {
      if (!impact.directory || impact.driveId !== this.choirId) return;
      this.confirmedAt = -Infinity;
      this.request?.controller.abort(); this.request = null;
      this.publish({ reading: { ...this.snapshot.reading, request: "idle" } });
      if (impact.dropAuthority && this.snapshot.access.kind === "opened") this.publish({ access: localAccess(this.snapshot.access), reading: { request: "idle", authority: "unconfirmed" } });
    });
    const cached = readDriveLibrary(this.ownerKey, this.choirId);
    const confirmed = Boolean(cached && (this.authenticated || this.ownerKey.startsWith("guest:")));
    this.confirmedAt = confirmed ? cached!.updatedAt : -Infinity;
    this.publish({
      view: viewControls(this.view),
      reading: { request: "idle", authority: confirmed ? "confirmed" : "unconfirmed" },
      access: cached
        ? (confirmed ? { kind: "opened", choir: cached.choir, result: cached.result, isMember: cached.isMember ?? false } : localAccess({ kind: "opened", choir: cached.choir, result: cached.result, isMember: cached.isMember ?? false }))
        : { kind: "loading", choir: readDriveSummary(this.ownerKey, this.choirId) ?? undefined },
    });
    // A warm snapshot already covers the first paint. On a cold start keep
    // restoration independent of session confirmation, which can restart load.
    if (cached) {
      void this.refreshIfStale();
      return;
    }
    this.localController = new AbortController();
    const signal = AbortSignal.any([this.ownerSignal, this.localController.signal]);
    const local = this.readLocal(signal);
    void local.then(access => {
      if (signal.aborted || !access || !["loading", "failed"].includes(this.snapshot.access.kind)) return;
      this.publish({ access });
    }).catch(() => undefined);
    void this.load(true, false, local);
  };

  stop = () => {
    this.active = false;
    this.stopMembershipWatch?.();
    this.stopObserving?.(); this.stopObserving = null;
    this.retainedSubscription?.unsubscribe();
    this.retainedSubscription = null;
    this.lifetimeController.abort();
    this.localController?.abort();
    this.request?.controller.abort();
    this.request = null;
    this.joinController?.abort();
    this.joinController = null;
  };

  whenSettled = () => this.request?.done ?? Promise.resolve();

  refreshIfStale = () => Date.now() - this.confirmedAt < NAVIGATION_FRESH_MS ? Promise.resolve() : this.refresh();

  refresh = () => {
    if (this.isActive() && !this.request && this.snapshot.access.kind === "failed") this.workspace = this.captureWorkspace();
    return this.load(this.snapshot.access.kind !== "opened");
  };

  changed = () => this.reload();

  // Saving offline and reconciling a write both need a persisted directory,
  // not the last usable list that ordinary navigation keeps on failure.
  refreshPersistedScores = async () => {
    const signal = this.ownerSignal;
    await this.reload({ requirePersistence: true });
    signal.throwIfAborted();
    const { access, reading, refreshMessage } = this.snapshot;
    if (!this.isActive() || this.request || this.confirmedAt === -Infinity || refreshMessage ||
        reading.authority !== "confirmed" || access.kind !== "opened") throw new Error("drive_refresh_unconfirmed");
    return access.isMember ? access.result.scores : undefined;
  };

  // A connection change replaces a read, not the user's first-visit intent.
  // Keep the pending read's requirements: a local projection can already be
  // visible while first-visit admission or required persistence is unfinished.
  restartRead = () => this.reload({
    allowAdmission: this.request?.allowAdmission ?? (this.snapshot.access.kind !== "opened"),
    requirePersistence: this.request?.requirePersistence ?? false,
  });

  private reload({ requirePersistence = false, allowAdmission = false }: { requirePersistence?: boolean; allowAdmission?: boolean } = {}) {
    if (!this.isActive()) return Promise.resolve();
    invalidateDriveLibrary(this.ownerKey, this.choirId);
    this.confirmedAt = -Infinity;
    this.request?.controller.abort();
    this.request = null;
    return this.load(allowAdmission, requirePersistence);
  }

  private scoreChanges = new Map<string, { change?: ScoreFileChange; request?: Promise<Response>; persistence?: Promise<void> }>();

  scoreChangeRecovery = (scoreId: string): "saved" | "unconfirmed" | undefined => {
    const change = this.scoreChanges.get(scoreId);
    return change === undefined ? undefined : change.change ? "saved" : "unconfirmed";
  };

  requestScoreChange = (change: ScoreFileChange): Promise<Response> => {
    const signal = this.ownerSignal;
    signal.throwIfAborted();
    if (!this.isActive() || this.scoreChanges.has(change.scoreId)) throw new Error("score_change_requires_read");
    // The library retains uncertainty across dialog closure. The request also
    // settles here after unmount, so a reopened dialog cannot read ahead of it.
    const pending: { change?: ScoreFileChange; request?: Promise<Response>; persistence?: Promise<void> } = {};
    this.scoreChanges.set(change.scoreId, pending);
    const request = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return this.transport.change(change, signal);
    }).then(async response => {
      signal.throwIfAborted();
      if (response.ok) {
        if (change.kind === "rename") {
          const { score } = await response.json();
          signal.throwIfAborted();
          if (score?.id !== change.scoreId || score.trashed !== false) throw new Error("score_rename_unconfirmed");
          change = { ...change, fileName: scoreFileNameSchema.parse(score.fileName) };
        }
        pending.change = change;
        this.projectScoreChange(change);
        // Persistence belongs to the library even if the dialog has closed.
        // Retain its outcome so an attached/reopened dialog can recover failures.
        pending.persistence = this.persistScoreChange(change, signal);
        void pending.persistence.catch(() => undefined);
      }
      else if (response.status < 500 && ![401, 403, 404, 409].includes(response.status)) this.scoreChanges.delete(change.scoreId);
      return response;
    }).finally(() => {
      pending.request = undefined;
    });
    pending.request = request;
    return request;
  };

  // A confirmed write is projected before any fallible storage/read work. Retrying
  // this completion repeats only local persistence and a fresh directory read.
  completeScoreChange = async (scoreId: string) => {
    const signal = this.ownerSignal;
    signal.throwIfAborted();
    if (!this.isActive()) throw new Error("drive_library_inactive");
    const pending = this.scoreChanges.get(scoreId);
    await pending?.request?.catch(() => undefined);
    signal.throwIfAborted();
    const change = pending?.change;
    if (change) {
      this.projectScoreChange(change);
      const persistence = pending.persistence;
      pending.persistence = undefined;
      await (persistence ?? this.persistScoreChange(change, signal));
    }
    signal.throwIfAborted();
    if (change?.kind === "rename") {
      // The receipt already identifies the saved name. Release this score
      // before reconciling, so another write can supersede the read.
      if (this.scoreChanges.get(scoreId) !== pending) return change;
      this.scoreChanges.delete(scoreId);
      this.confirmedAt = -Infinity;
      void this.load(false, true);
      return change;
    }
    await this.refreshPersistedScores();
    signal.throwIfAborted();
    if (this.scoreChanges.get(scoreId) === pending) this.scoreChanges.delete(scoreId);
    return change;
  };

  private projectScoreChange(change: ScoreFileChange) {
    this.request?.controller.abort(); this.request = null;
    this.localController?.abort();
    const access = this.snapshot.access;
    if (access.kind !== "opened" || access.retained) return;
    const scores = applyScoreFileChange(access.result.scores, change);
    const next = { ...access, result: { ...access.result, scores } };
    rememberDriveLibrary(this.ownerKey, this.choirId, next, this.confirmedAt);
    this.publish({ access: next });
  }

  private async persistScoreChange(change: ScoreFileChange, signal: AbortSignal) {
    const workspace = await this.workspace;
    signal.throwIfAborted();
    if (!workspace) throw new Error("local_directory_unavailable");
    await recordLocalDriveScoreChange(workspace, change, signal);
  }

  confirmAttachment(attachment: ScoreAttachment, created: boolean) {
    const access = this.snapshot.access;
    if (!this.isActive() || access.kind !== "opened" || access.local) return;
    const previous = access.result.scores.find(item => item.id === attachment.scoreId);
    if (!previous) return;
    // The attachment triggers touch the parent score with the same timestamp.
    // A directory that already includes this write must not count it twice.
    const added = created && attachment.updatedAt > previous.updatedAt;
    const score = { ...previous, updatedAt: Math.max(previous.updatedAt, attachment.updatedAt),
      ...(added && { attachmentCount: (previous.attachmentCount ?? 0) + 1 }),
      ...(added && attachment.kind === "musicxml" && { musicXmlCount: (previous.musicXmlCount ?? 0) + 1 }),
    };
    const scores = access.result.scores.map(item => item === previous ? score : item);
    this.publish({ access: { ...access, result: { ...access.result, scores } } });
    return { previous, score };
  }

  confirmName = async (name: string) => {
    if (!this.isActive() || this.snapshot.access.kind !== "opened") return;
    this.request?.controller.abort();
    this.request = null;
    this.localController?.abort();
    const access = { ...this.snapshot.access, choir: { ...this.snapshot.access.choir, name } };
    rememberDriveLibrary(this.ownerKey, this.choirId, access, this.confirmedAt);
    this.publish({ access });
    const signal = this.ownerSignal;
    const workspace = await this.workspace;
    if (workspace) await renameLocalDriveDirectory(workspace, name, signal);
  };

  setSearch = (search: string) => this.updateView({ search, scrollTop: 0 });
  setSort = (sort: LibrarySort) => this.updateView({ sort });
  setSortDirection = (direction: LibrarySortDirection) => {
    if (direction === librarySortDirection(this.view)) return;
    this.updateView({ sortDirections: { ...this.view.sortDirections, [this.view.sort]: direction } });
  };
  rememberScroll = (scrollTop: number) => {
    // Scroll events during a pending DOM restore must not erase its target.
    if (this.restorePending) return;
    this.updateView({ scrollTop });
  };
  prepareScoreOpen = (scrollTop: number) => {
    if (!this.isActive()) return;
    this.restorePending = false;
    this.updateView({ scrollTop });
    prepareDriveLibraryReturn(this.ownerKey, this.choirId);
  };
  requestScrollRestore = () => {
    this.restorePending = true;
  };
  restoreScroll = (apply: (scrollTop: number) => void) => {
    if (!this.isActive() || !this.restorePending || this.snapshot.access.kind !== "opened") return;
    this.restorePending = false;
    apply(this.view.scrollTop);
  };

  join = async (displayName: string) => {
    const t = getMessages(getCurrentLocale(), "library");
    if (!this.isActive() || this.snapshot.joining) return;
    const controller = new AbortController();
    this.joinController = controller;
    this.publish({ joining: true, joinMessage: null });
    try {
      const message = await this.transport.join(displayName, AbortSignal.any([controller.signal, this.ownerSignal]));
      if (!this.isActive() || controller.signal.aborted) return;
      this.publish({ joinMessage: message });
      if (!message) await this.changed();
    } catch {
      if (!controller.signal.aborted) this.publish({ joinMessage: t("driveLibraryCloudDiskCannotAdded") });
    } finally {
      if (this.joinController === controller) {
        this.joinController = null;
        this.publish({ joining: false });
      }
    }
  };

  private load(allowAdmission: boolean, requirePersistence = false, initialLocal?: Promise<OpenedAccess | null>): Promise<void> {
    if (!this.isActive()) return Promise.resolve();
    if (this.request) return this.request.done;
    const controller = new AbortController();
    const requestedAt = Date.now();
    // Register before calling the adapter, including an adapter that throws.
    const ownerSignal = this.ownerSignal;
    const workspace = this.workspace;
    const authenticated = this.authenticated;
    const epoch = authenticated ? membershipEpoch(this.ownerKey, this.choirId).catch(() => undefined) : undefined;
    const signal = AbortSignal.any([controller.signal, ownerSignal]);
    const pending = { controller, done: Promise.resolve(), allowAdmission, requirePersistence };
    this.request = pending;
    this.publish({ reading: { ...this.snapshot.reading, request: "pending" } });
    pending.done = Promise.resolve().then(() => {
      signal.throwIfAborted();
      // A temporary cloud pause cannot replace newer displayed data with an older local write.
      if (!authenticated && this.ownerKey.startsWith("user:") && this.snapshot.access.kind === "opened") return this.snapshot.access;
      if (!authenticated && this.ownerKey.startsWith("user:")) return initialLocal ?? this.readLocal(signal);
      return this.transport.load(signal, allowAdmission, authenticated);
    })
      .then(async (access) => {
        if (this.request !== pending || !this.isActive() || controller.signal.aborted) return;
        if (!access || access.kind === "failed") {
          await this.failed(signal, access?.kind === "failed" && access.authenticationRequired);
          return;
        }
        const expectedEpoch = await epoch;
        if (access.kind === "opened" && !access.local) {
          const captured = await workspace;
          if (!captured && requirePersistence) throw new Error("local_directory_unavailable");
          if (captured) {
            const persisted = rememberLocalDriveDirectory(captured, access.choir, access.result.scores, signal, access.isMember && !access.choir.isPreviewEntry, access.result.permissions.capabilities, access.result.storage, requestedAt, expectedEpoch);
            const accepted = requirePersistence ? await persisted : await persisted.catch(() => undefined);
            if (accepted === false) return;
          }
        }
        // A denial from before removal must not revoke a later re-admission.
        if ((access.kind === "denied" || access.kind === "not-found") && expectedEpoch !== undefined &&
            expectedEpoch !== await membershipEpoch(this.ownerKey, this.choirId).catch(() => expectedEpoch)) return;
        if (this.request !== pending || signal.aborted) return;
        if (access.kind === "opened") {
          if (!access.local) { this.confirmedAt = Date.now(); rememberDriveLibrary(this.ownerKey, this.choirId, access, this.confirmedAt); }
        } else if (access.kind === "join-required") {
          invalidateDriveLibrary(this.ownerKey, this.choirId);
        }
        this.publish({ reading: { request: "pending", authority: access.kind === "denied" || access.kind === "not-found" ? "revoked" : access.kind === "opened" && !access.local ? "confirmed" : "unconfirmed" } });
        this.localController?.abort();
        if (access.kind === "denied" || access.kind === "not-found") {
          this.withdrawMembership();
          const captured = await workspace;
          if (captured) await rememberDriveAccessRevoked(captured, signal, expectedEpoch).catch(() => undefined);
          const scores = captured ? await readRetainedScores(captured).catch(() => []) : [];
          if (signal.aborted) return;
          const retained = this.retainedAccess(scores);
          this.publish({ access: retained, refreshMessage: null });
          this.watchRetained(captured, ownerSignal);
        } else {
          if (access.kind === "opened" && !access.retained) {
            this.retainedSubscription?.unsubscribe(); this.retainedSubscription = null;
          }
          if (access.kind === "opened" && access.retained) this.watchRetained(await workspace, ownerSignal);
          this.publish({ access, refreshMessage: null });
        }
      })
      .catch(async () => {
        if (this.request === pending && !controller.signal.aborted) await this.failed(signal);
      })
      .finally(() => { if (this.request === pending) { this.request = null; this.publish({ reading: { ...this.snapshot.reading, request: "idle" } }); } });
    return pending.done;
  }

  private retainedAccess(scores: ScoreSummary[]): OpenedAccess {
    const t = getMessages(getCurrentLocale(), "library");
    return { kind: "opened", local: true, retained: true, isMember: false,
      choir: { id: this.choirId, name: t("driveLibraryMusicScoresRetainedDevice"), guestAdmissionMode: "invite" },
      result: { scores, permissions: { capabilities: noCapabilities() }, storage: { usedBytes: 0, limitBytes: 1 } } };
  }

  private withdrawMembership() {
    this.confirmedAt = -Infinity;
    invalidateDriveLibrary(this.ownerKey, this.choirId);
    notifyDriveAccessRevoked(this.choirId);
    revokeDriveReadResources(this.choirId, this.ownerKey);
    this.publish({ access: this.retainedAccess([]), reading: { request: this.snapshot.reading.request, authority: "revoked" }, refreshMessage: null });
  }

  private watchRetained(captured: LocalWorkspace | null, ownerSignal: AbortSignal) {
    const t = getMessages(getCurrentLocale(), "library");
    this.retainedSubscription?.unsubscribe();
    if (captured) this.retainedSubscription = liveQuery(() => readRetainedScores(captured)).subscribe({
      next: scores => {
        const current = this.snapshot.access;
        if (!ownerSignal.aborted && current.kind === "opened" && current.retained) this.publish({ access: { ...current, result: { ...current.result, scores } } });
      },
      error: error => {
        const current = this.snapshot.access;
        if (!ownerSignal.aborted && current.kind === "opened" && current.retained) {
          if (error instanceof LocalWorkspaceOwnerChangedError) {
            this.publish({ access: { ...current, result: { ...current.result, scores: [] } }, refreshMessage: t("driveLocalIdentityChanged") });
          } else this.publish({ refreshMessage: t("driveLocalDirectoryReadFailed") });
        }
      },
    });
  }

  private async readLocal(signal: AbortSignal): Promise<OpenedAccess | null> {
    const t = getMessages(getCurrentLocale(), "library");
    const captured = await this.workspace;
    if (this.ownerKey.startsWith("user:") && !captured) throw new Error("local_directory_unavailable");
    const directory = this.ownerKey.startsWith("user:")
      ? (await readLocalDriveDirectories(this.ownerKey.slice(5), this.choirId))[0]
      : captured ? await localDatabase.driveDirectories.get(JSON.stringify([captured.ownerKey, this.choirId])) : null;
    signal.throwIfAborted();
    if (directory?.accessRevoked && captured) return this.retainedAccess(await readRetainedScores(captured));
    if (this.ownerKey.startsWith("guest:")) {
      if (!captured) return null;
      // A first PDF open can create the guest workspace after bootstrap, so
      // there may be saved files without a persisted directory. Preview files
      // use a separate owner. Never merge the two sets or grant membership.
      const preview = { ...createLocalWorkspace(experienceOwnerKey(captured.ownerKey), this.choirId, ""), sessionEpoch: captured.sessionEpoch };
      let isPreview = directory?.choir.isPreviewEntry === true;
      let scores = await readRetainedScores(isPreview ? preview : captured);
      if (!directory && !scores.length) {
        scores = await readRetainedScores(preview);
        isPreview = true;
      }
      signal.throwIfAborted();
      if (!scores.length) return null;
      return { kind: "opened", local: true, isMember: false,
        choir: directory?.choir ?? { id: this.choirId, name: t("driveLibraryMusicScoresRetainedDevice"),
          guestAdmissionMode: "invite", ...(isPreview && { isPreviewEntry: true as const }) },
        result: { scores, permissions: { capabilities: noCapabilities() }, storage: { usedBytes: 0, limitBytes: 1 } },
      };
    }
    // A missing row is not a known empty directory during a first online visit.
    if (!directory && this.authenticated) return null;
    const choir = directory?.choir ?? readDriveSummary(this.ownerKey, this.choirId);
    return { kind: "opened", local: true, isMember: false, placeholder: !choir,
      rememberedMembership: directory?.membership ?? false,
      managementVisible: hasManagement(directory?.capabilities ?? noCapabilities()), rememberedCapabilities: directory?.capabilities,
      choir: choir ?? { id: this.choirId, name: t("drive"), guestAdmissionMode: "invite" },
      result: { scores: directory?.scores ?? [], storage: directory?.storage ?? { usedBytes: 0, limitBytes: 1 }, permissions: { capabilities: noCapabilities() } },
    };
  }

  private async failed(signal: AbortSignal, authenticationRequired = false) {
    const t = getMessages(getCurrentLocale(), "library");
    this.confirmedAt = -Infinity;
    const current = this.snapshot.access;
    if (current.kind === "opened") {
      if (!authenticationRequired) {
        if (!current.local) rememberDriveLibrary(this.ownerKey, this.choirId, current, -Infinity);
        this.publish({ refreshMessage: t(refreshFailed) });
        return;
      }
      invalidateDriveLibrary(this.ownerKey, this.choirId);
      this.publish({ access: localAccess(current), reading: { request: "pending", authority: "signed-out" }, refreshMessage: t("driveLibraryLoginHasExpiredLog") });
      const workspace = await this.workspace;
      if (workspace) await clearLocalDriveMaterials(workspace, signal).catch(() => undefined);
      return;
    }
    if (authenticationRequired) {
      invalidateDriveLibrary(this.ownerKey, this.choirId);
      this.publish({ reading: { request: "pending", authority: "signed-out" } });
      const workspace = await this.workspace;
      if (workspace) await clearLocalDriveMaterials(workspace, signal).catch(() => undefined);
    }
    let local: OpenedAccess | null;
    try { local = await this.readLocal(signal); }
    catch {
      if (!signal.aborted) this.publish({ access: { kind: "failed" }, refreshMessage: t(authenticationRequired ? "driveLibraryLoginHasExpiredLog" : "driveLocalDirectoryUnreadable") });
      return;
    }
    if (signal.aborted) return;
    this.publish({ access: local ?? { kind: "opened", local: true, isMember: false,
      choir: readDriveSummary(this.ownerKey, this.choirId) ?? { id: this.choirId, name: t("drive"), guestAdmissionMode: "invite" },
      result: { scores: [], permissions: { capabilities: noCapabilities() }, storage: { usedBytes: 0, limitBytes: 1 } } }, refreshMessage: t(authenticationRequired ? "driveLibraryLoginHasExpiredLog" : refreshFailed) });
  }

  private updateView(update: Partial<LibraryView>) {
    if (!this.isActive()) return;
    const view = { ...this.view, ...update };
    const previous = this.view;
    if (view.search === previous.search && view.sort === previous.sort && view.scrollTop === previous.scrollTop && view.sortDirections === previous.sortDirections) return;
    rememberLibraryView(this.ownerKey, this.choirId, view);
    this.view = view;
    if (view.search !== previous.search || view.sort !== previous.sort || view.sortDirections !== previous.sortDirections) {
      this.publish({ view: viewControls(view) });
    }
  }

  private isActive() { return this.active && !this.ownerSignal.aborted; }

  private publish(update: Partial<DriveLibrarySnapshot>) {
    if (!this.isActive()) return;
    const next = { ...this.snapshot, ...update };
    if (update.access || update.view) {
      next.scores = next.access.kind === "opened"
        ? selectLibraryScores(next.access.result.scores, next.view.search, next.view.sort, this.ownerKey, this.choirId, librarySortDirection(next.view))
        : [];
    }
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }
}
