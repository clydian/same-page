# Stable and beta frontend release channels

2026-11-17：本文的分项授权决定由迁移 0039 取代。产品管理员统一管理乐谱、发布通道和反馈；以原发布管理员名单为唯一迁入来源，云盘权限不授予后台权限。旧授权表改为只读兼容视图，旧 Worker 与最终 SQL 守卫读取同一名单；部署／回退及权限变化见[产品后台运维说明](../operations/product-admin.md)。其余数据、并发、隐私和审计边界继续有效。

Issue #539. Date: 2026-10-22. Extends ADR-0020 without changing business storage.

The registry is one record containing pending choice, server confirmation and last
permitted display. Selection and activation serialize through the same Web Lock;
online reconciliation consumes interrupted pending state without recreating Cookies.
Stable and beta use the same cache-first navigation rule. Under the selection
lock, an activated, previously verified shell may open before online readback
only when its required cache entries are present, its HTML passes integrity
verification, it is not a candidate, no selection is pending, and confirmation
exactly matches the committed display permit for that build. This reuses an
existing permit. It never grants a first display or confirms a selection.
Repair, historical fallback and activation retain their admission checks.

The page reads the authoritative Cookie on startup, reconnect, foreground
and cross-window selection signals. Until that read succeeds, a previously
permitted beta can remain visible even if the Cookie expired. A different
confirmed target ends cache-first eligibility for the old build. Prepare it
through the existing updater and hand over only when all windows are safe.
A missing target or blocked handover leaves the running document intact.
Selection alone must never claim that the target is running. A failed read
does not create a permit, restore a Cookie or complete a pending switch.

Use one origin, one `/sw.js` registration with root scope, one compatible backend and
one business IndexedDB. A durable HttpOnly channel Cookie defaults to stable. Its
server readback is authoritative online. A separately owned public shell receipt
permits offline display of the last successfully activated complete release; neither
pending preference nor a waiting candidate grants display permission.
An already permitted complete shell in the same channel remains readable when
refreshing its receipt fails at quota; first permission for a different shell or
channel still requires a successful durable write. Offline UI identifies the
running channel from that build's permitted receipt, without restoring a Cookie
or treating local metadata as online authority.
If both channels select the already-permitted running build, confirmed online
readback may update its channel attribution without a reload or a new display grant.

The about page combines channel selection, running version and update feedback.
Ordinary updates within a channel retain normal update wording. Product operators
enter the existing backend from the personal menu only after server confirmation;
drive ownership does not confer backend or release authority. Release tables,
promotion confirmation and audit history display the original version from the
sealed build.json; hashes remain internal identities and collapsed diagnostics.
Missing version metadata is explicit, never reconstructed from upload time.

A prepared handover explicitly deferred by other windows may show one polite
reminder per waiting worker in the current page lifetime. It appears only in a
visible, idle drive file library after at least ten seconds of deferral, dismisses
after eight seconds (paused during hover/focus), and links to the about page.
Readers, playback, operations, inputs and overlays keep their existing vetoes.
Resource failures and unknown handover failures do not trigger this reminder.
The reminder never bypasses or holds the update safety gate.

Frontend artifacts live in a dedicated private R2 bucket at immutable build-prefixed
paths. A full SHA identifies exactly one sealed artifact. The uploader claims the
complete inventory before writing resources, conditionally creates every key and
seal, and verifies readback. A retry must reuse original bytes; rebuilding the same
SHA with new timestamps is a collision. D1 records the seal digest, readiness and
CAS-protected stable/beta pointers. Stable promotion rechecks independently granted
release authority and the authenticated live session in a trigger which atomically
commits the audit record and pointer change. No product membership or XML authority
implicitly grants release authority.

Worker-first routing keeps HTML, SW and dynamic legacy manifests private/no-store;
fixed frontend resources are immutable and missing files never become SPA HTML.
The worker attaches security headers itself. Canonical cached `/` is repaired from
its own immutable index URL, independently of the selected target. Candidate install,
manual handover, activation and navigation enforce admission. Browser auto-activation
without clients grants no exception. Existing cross-window vetoes continue to apply.

For the current small user base and rapid iteration, the storage gate checks a
small explicit set of business IndexedDB and shared sync representation boundaries
listed in `scripts/release-contract.mjs`, plus Dexie and Zod versions. It does not freeze all callers, UI implementation or
server migrations. This replaces the original transitive-source fingerprint, which
also rejected harmless UI changes. Existing sealed artifacts remain immutable;
comparison can read the same boundary entries from an older broad inventory.
A synthetic probe built from each sealed artifact also runs actual draft/queue/push/pull
mergers and a Blob/outbox/conflict/owner fixture through stable → beta → stable → beta
in isolated Chromium and WebKit persistent profiles. The report binds both probe
digests and the current stable target; beta admission and stable promotion require
this recorded proof. The probes use parsed protocol responses; SQL/API validation
remains in the Worker integration suite. Neither the probes nor reports are served through the frontend file inventory.
PR CI can read only the current stable probe and contract through the narrow
public `/api/release-storage-baseline` endpoint. It verifies both original objects
against the D1-verified manifest, ignores channel cookies and returns no user data.
This deliberately makes the current stable synthetic test code public, not the
bucket, historical objects or compatibility reports. Stable promotion changes the
source atomically through its existing pointer; no mirror, copy, updater or cleanup
job is needed. Deployment still rechecks the actual current stable under its lock.
See [the CI baseline runbook](../operations/storage-ci-baseline.md).

Beta admission compares those boundaries against the actual stable artifact and
requires the artifact round trip above. UI changes, compatible backend changes and
ordinary bug fixes can proceed without a new bridge. Business schema and shared
sync representation changes still require a reviewed compatibility bridge; no
override flag waives this gate. App-shell updates never copy, clear or downgrade
business data.

An incident operator may stop distributing a faulty beta by moving only beta back
to the current ready stable release with an exact expected-beta/revision CAS. This
uses the existing controlled operations CLI, adds no history picker, and leaves
stable, artifacts and business data unchanged. Pause CI while doing this and record
the operator, reason and before/after pointers in the incident record. Cached and
offline clients cannot be immediately recalled; resumed normal CI admits a later
verified repair commit through the usual gates, without readmitting the faulty SHA.

No frontend object TTL or automatic server GC in this phase. Browser-owned caches
continue ADR-0020 retention. Retiring server versions requires a separate supported
client/resource policy. Native APK releases remain separate.

This code ships with channel routing disabled for the controlled bridge transition.
Enabling it requires a separately authorized rollout, provisioned bucket, recorded
stable baseline and offline/mobile validation. It must never deploy automatically
as part of local development or review.

## One-off historical resource cleanup (2026-10-28, #607)

The operator explicitly limits this first cleanup to retaining the current stable
and beta full artifacts; earlier stable versions need no support for this cleanup.
A manual preview binds the D1 revision, verified current artifacts, full R2 inventory
and exact deletion list. A separate manual apply consumes that reviewed digest
under the production deployment lock and stops when production state changes.
Only historical `releases/<SHA>/` objects are eligible. Shared legacy resources,
unknown prefixes, compatibility reports and D1 audit records remain retained until
their dependencies are separately resolved. No automatic GC, TTL or permanent
two-version retention policy is introduced. See
[the operation runbook](../operations/frontend-release-cleanup.md).
