# Allow verified offline access without requiring installation

The same Web/PWA product will work across devices without requiring installation. Offline availability is claimed only after the score and required annotation data have been fully stored and verified on that device. Every complete offline workspace is namespaced by an opaque local owner, choir, and score: authenticated owners derive from the Better Auth user ID, while guests receive an unshared device-local random owner. An expired online session does not block the last authenticated user from opening or editing that workspace, but synchronization requires the same user to reauthenticate. Activating another user invalidates the previous workspace before local results can be displayed or written. Explicit logout warns about unsynchronized work, removes private and mutable state, and moves only scrubbed synchronized shared content into a fresh guest workspace. PWA installation remains a strong recommendation rather than an access gate.

Opening a score automatically prepares the current display mode's offline copy without blocking online reading on successful storage or snapshot verification. A matching verified local copy has first choice, with a bounded wait so slow local storage cannot block the cloud path. PDF preparation reuses the displayed immutable version's bytes when available; the complete checksum, app shell and owner-scoped annotation checks still gate activation. Failures retain the previous copy and expose an explicit retry, rather than claiming that a viewed score is available offline.

Library opening and offline saving share an owner-scoped download of the same immutable PDF version, including its real byte progress and size/checksum verification. The library downloads the complete file before decoding it and navigating; download or decode failure leaves the list available for retry. Downloaded bytes and a complete offline copy remain separate results: failure to persist an offline copy or the absence of an app shell cannot block online reading or certify offline availability. Cancelling an open releases only that request; an explicit offline save keeps its own download lease until its existing preparation finishes. The reader's document cache reuses the decoded document on navigation and immediate reopening.

Offline preparation is shared within one tab for the same local owner, effective session, drive, score, immutable PDF version and display mode. Reader automatic intent lasts until that reader exits or changes target. Successful PDF opens from the library also retain the shared task across in-app navigation, reusing the complete downloaded bytes with the ownership and cleanup fences captured when opening began. The reader can render as soon as decoding succeeds while offline preparation finishes the app-shell, annotation and storage checks. Cancelling before decoding completes withdraws the open's intent. An explicit download or retry can also retain the task across navigation. Closing the tab does not promise completion and no persistent background scheduler is introduced. Losing the confirmed online identity, logout or scoped file cleanup invalidates preparation regardless of intent; returning to the same user cannot reuse a prior session's task. Cross-tab coordination remains the activation transaction's owner/session, active-copy and cleanup fences.

Preparation state and verified-copy availability are independent. A pending or failed replacement never certifies the requested version or display mode, and a failure preserves any previously verified copy. Both reader and library observe structured preparation results through the offline module. The reader only selects its display target, first-display trigger and reusable PDF bytes; the library expresses explicit download intent.

Application entry restores the last local owner independently from online session confirmation. Checking, temporary network/service failure, and a confirmed absent session are distinct states; only a confirmed authenticated session enables cloud synchronization. Owner-scoped persisted drive directories are navigation metadata, not membership or downloaded-content evidence. Explicit logout removes those directories along with private local data. Reconfirming the same user updates the reader's online capability without replacing its local editing session or reading position.

Local file cleanup deletes only owner-authorized PDF records and advances a persistent owner/drive/score fence in the same transaction. Every download activation compares its captured fence, including downloads started before any active copy existed. Existing readers stop automatic preparation after cleanup, while held immutable blobs remain usable. New explicit opens may prepare another copy. Annotation state, outbox, conflicts, directory and login state are outside file cleanup.

The current drive directory and retained offline copies are independent. Complete successful directory responses replace directory membership; a confirmed deletion removes its entry immediately even when the subsequent refresh fails; local copies never fill absent entries. Retained copies remain discoverable under the current drive's local storage, with the same reader authorization and read-only recovery rules. Following confirmed access revocation, the same drive list instead shows only verified retained copies, preserving search and sort. The owner-scoped revocation marker persists across offline reopening and is replaced only by a successful directory response; missing authentication and transient failures do not create that marker. Metadata refresh can remove or update snapshot layers, but cannot certify newly discovered layer content as downloaded.

Application updates check and prepare automatically in the background. Once all same-origin application windows close, the browser automatically activates the prepared worker; a later application start uses the new version without an update-button click. A foreground return may resume the existing page rather than start a new one, and does not force a reload. About offers an optional immediate update for users who want the new version before ending the current run; only that explicitly requested handover may reload an already displayed application. The handover retains the existing message names and adds an explicit-request flag: the new worker and clients veto older automatic requests, while old clients can still answer a new explicit request using their existing safety checks. Before a forced live-window handover, the waiting worker asks every same-origin window/PWA; missing replies veto activation. Each client also checks again before reloading. Reader routes, active exit/save guards, dialogs, focused input and in-progress operations prevent reload. Reliably saved drafts do not require cloud synchronization. About/update status identifies the running build separately from a prepared update.

Issue #221 separates immutable file records (`offlineScores`) from mutable, owner-scoped annotation snapshots (`offlineSnapshots`). Version 11 extracts existing snapshots without resetting the database or changing draft, outbox, conflict or directory records. It reads files individually and leaves unreadable records in place; it never rewrites legacy Blobs merely to remove the now-unused embedded snapshot field. Runtime readers use only the separate snapshot table. Malformed snapshots remain stored but cannot certify a copy or participate in another score's permissions refresh. Layer refresh and drive-wide revocation transact only over annotation metadata and snapshots, never other scores' PDF Blobs. Activation, replacement, file cleanup and logout maintain both halves in one transaction. A missing snapshot cannot certify a file as an offline copy; restoration reads the current persisted snapshot and never falls back to a stale in-memory snapshot after cleanup.

Offline preparation performs a fresh layer request and complete content pull without pushing the local outbox. Unsynced intent remains in the annotation store and snapshot; an upload failure cannot block preparing otherwise complete readable content. A failed permission check or content pull still prevents activation, independently from successful PDF checksum validation. The UI distinguishes local file reads, offline preparation and annotation preparation/sync failures. Inspecting retained copies isolates an unreadable score instead of failing the whole drive list.

Issue #393 keeps the same local user's application presentation through online identity confirmation. Startup restores saved drive navigation before querying memberships, and explicit home visits retain their intent. The drive picker uses one mounted view for local directories and confirmed memberships; pending network reads do not hide a restored directory, while a successful empty response remains authoritative. Local read failure is distinct from an empty directory.

A transient online identity failure pauses navigation resources: cancel outstanding reads, fence their late responses, and drop mutation authority while retaining display data under the same local owner. Reconfirmation of the same online session refreshes those resources before re-enabling mutation. Confirmed absence, another user, another effective session, explicit logout and resource-specific 401/403/404 retain their existing clearing and privacy rules. Settings wait for identity resolution before issuing cloud reads and use local ownership for their mounted lifetime. Reading an old configuration or directory never grants cloud capability. Existing settings inputs and trash contents remain mounted while cloud operations are unavailable. Retained child views clear their protected content on endpoint-specific denial and fence mutations across writable-state changes, including response-body parsing. An interrupted settings save releases its busy state, preserves the draft and requires an explicit authoritative reread before another save; local restoration may complete during a temporary online pause but cannot repopulate a definitively cleared resource. No server endpoint, persistent format or schema changes are introduced.

Issue #397 retains the drive presentation under the remembered session during a temporary cloud check/failure, without granting mutation authority from that session. Display-name, score-operation and upload dialogs keep their input while operations are paused; waiting uploads require an explicit resume after recovery, and uncertain submissions require a reread. A changed effective session still replaces those lifetimes. Personal entry buttons use a stable icon, with display names inside the menu. Startup, route-code loading and directory loading share the drive header layout. Read attachment metadata remains visible while temporarily disconnected, but opening/downloading/editing stays online-only; denial and effective-session/owner changes clear it. No persisted storage or endpoint format changes are introduced.

Issue #404 prepares an unready score from its library row, with byte download progress followed by verification/storage phases, before navigating to the reader. A verified retained copy opens directly. A preparation failure offers retry and an explicit online-open fallback; storage success is never the only online reading path. Navigation, a newer open or a changed target/session fences late automatic navigation; its explicit preparation can still finish. Progress appears only in the existing right-hand offline button as a filled circle, with an indeterminate state for verification/storage. The PDF icon stays unchanged; no extra progress text or cancel action is added to the row. Failure details, retry and online-open fallback live in the same offline button's popover. Without an active offline app shell or established local workspace, the library opens online immediately. Direct reader links retain the existing non-blocking automatic preparation.

Preparing the main score also attempts to retain its attachment directory, never attachment bodies. Attachment metadata is optional and cannot certify or block a main score's offline readiness. Persisted owner/drive/score metadata uses additive namespaced system records, without a database version or API change. Successful reads replace records, transient errors retain them, and logout/confirmed drive or attachment denial remove protected directories and fence late writes. Offline users can expand known attachment names and types; only clicking an unavailable item shows a local connection hint. Unknown metadata is distinct from a known empty list. Existing copies gain metadata on the next successful online attachment read or explicit preparation, without redownloading attachment files.


MusicXML practice adds an optional, on-demand public resource bundle; ordinary
shell installation does not fetch its engine, workers, fonts or soundfont. The
shell includes only the matching build-specific bundle manifest. Build-scoped
font and soundfont URLs and content-hashed scripts prevent mixed releases. Every
resource is size/hash checked before storage and readiness; a retry fills missing
resources without removing an older usable bundle. The existing shell collector
retires only the corresponding optional public bundle after the shell's live-page,
worker, rollback and grace-period protections allow retirement.

Original XML/MXL bytes live in additive `offline-musicxml` records with Blob
fields in the existing IndexedDB system store, without a database version upgrade
that could close older active clients. They are scoped to local owner, drive, score, attachment and revision. Preparation captures
navigation, workspace-session, attachment-denial and local-file-cleanup fences
before network work, checks logout inside its activation transaction, and replaces
older attachment revisions only after a successful write. Logout deletes these
protected files rather than transferring them to a guest. File cleanup removes
only matching raw files in addition to PDFs, leaving notes and directories intact.
A cached attachment directory, verified retained-score authority, complete matching
shell and fully verified optional bundle are required for **offline use** of a stored original.
Confirmed API denial or deletion clears attachment authority and raw files; network errors
and service failures may use a verified local copy. Prepared player objects remain
memory-only. No playback position, mix or speed is persisted.


Issue #551 separates authorized online source reuse from offline certification.
Each online open requests fresh metadata in parallel with offline verification.
A fully offline-ready copy can open immediately. A later denial or revision
change stops that opening. Without offline eligibility, fresh metadata still
precedes reuse of a matching memory preparation, a checksum-verified original
or a revision-locked download. Local reads have
a bounded budget; unavailable storage may forgo all local reuse and writes while
continuing the freshly authorized network path. Local content never grants cloud
authority. Confirmed denial, identity changes, cleanup and late writes retain the
existing fences. No database version or stored-record format changes are needed.

The 250 ms foreground read budget controls when a network download may start.
The original local transaction queues one account and cleanup snapshot before
that download. If the read budget expires, background saving may wait up to
15 seconds for that same snapshot and recheck it. A late cache hit cannot
replace the downloaded input or populate the prepared cache.

If opening loses its initially captured local access, it cannot automatically
capture a replacement write lifetime after download or player preparation. It
reports offline preparation as incomplete and offers an explicit retry. That
retry is a new preparation intent: it captures a fresh, bounded local lifetime
before requesting current attachment metadata, rechecks that lifetime after the
metadata response, then may save the already downloaded matching original.
Cleanup during the retry's authorization still rejects the write. Neither the
fallback nor its retry retains the abandoned prepared-cache identity.

Automatic MusicXML saving begins when the selected session becomes playable,
including when the user is viewing the original PDF. Closing practice releases
the player immediately while an authorized original can finish committing
under its original workspace and cleanup fences. A delayed save cannot replace
a newer stored attachment revision. The player and lists share the last verified
display result for the current account, session and score revision while local
checks run again. This result never authorizes an opening.
Saving the raw original succeeds independently of optional public assets; it does
not certify offline readiness. Public bytes may be copied from a previous build
only after target size/hash and MIME checks, into the destination build's own
cache. The shell collector and all old-build URLs remain unchanged. Only the
private completion path of that same preparation may reuse its just-completed
public-bundle audit; it still checks attachment directory, retained-score
authority, original-byte integrity and every local lifetime fence. A later
independent offline read always audits current stored public bytes again.
