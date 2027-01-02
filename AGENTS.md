## Agent skills

### Project skills

Before using a skill in `.agents/skills`, read `docs/agents/project-skills.md`
for SamePage's scope, safety, and verification constraints. These vendored
methods do not override project instructions or the user's authorization.

For HTML, CSS or client-side JS, start with `$modern-web-guidance`.
When building or reviewing UI, use `$impeccable` for visual direction,
hierarchy and polish, and `$web-design-guidelines` for interaction,
accessibility and interface quality. Choose by task and combine overlapping
findings in one review.

### Development stage

This product is in active use. Preserve existing user data and deployed-client
compatibility when changing schemas, APIs, or local storage. Plan safe migrations
and rollout transitions alongside changes to callers, tests, and documentation.

When the long-term solution is clear and feasible now, implement it directly.
Keep it simple and skip an interim patch.

### Weak networks and offline use

Anything readable offline for the current account must open immediately online too, with permission checks and refreshes in the background.

Prioritize uninterrupted reading, playback and editing on unreliable networks.
Do not interrupt active work or discard verified local data just to handle rare
logout or revocation races. A timeout, disconnect or bare HTTP status alone
does not confirm lost access. Preserve account isolation and honor explicit
logout and confirmed access changes.

### Client network requests

Send first-party business API paths through `diagnosticFetch`, or `diagnosticRead`
for complete files. Use `diagnosticWrite` for single-attempt operations, including
polls that advance jobs. Keep caller cancellation and receipt checks. For native
media, downloads and uploads use the existing connection endpoint builders.
Keep host-bound release selection, public assets and external URLs separate.

### Established UI decisions

Show only what helps users understand, decide, or act, making problems that
need attention clear and leaving out implementation details and repeated status.

Unless the user explicitly asks for a change, preserve deliberate UI choices
during design reviews. Keep the dismissible install prompt prominent above
the file list and distinct from joining a drive. Keep drive switching on Home.
Show the drive name in the existing Scores and Materials search placeholders
without adding a heading or switcher. Use the same paperclip and count for
attachments, including uploaded MusicXML. Show the score confirmation dialog
first when practice ends.

On standalone collection pages with one primary add action, use the existing
bottom-right + button. Keep each Home section’s link visible and
consistent regardless of item count (e.g. “全部公告” or “全部日程”). Use “保存”
to submit a form and “完成” to finish editing or reordering and reliably
commit changes. Keep edit and trash icons in consistent positions on detail
pages. Confirmations must distinguish canceling an event (history retained),
permanent deletion, and removing a reference (original unchanged).

### Reader toolbar

Keep the score in focus when proposing features, opening issues, implementing
changes or reviewing PRs. Keep manual note sync in “更多 → 同步”. Unless the
user explicitly requests it, do not propose or add a sync or refresh shortcut
to the expanded reader toolbar, a floating button or an automatic popup.
Saving a tap alone does not justify promoting a secondary action. For stale
notes, investigate sync timing and recovery first. See [ADR-0010](docs/adr/0010-use-a-content-first-single-page-reader-shell.md#读谱工具栏与笔记同步).

### Testing

Keep the cheapest reliable regression for each distinct, consequential failure.
Verify copy, styling and incidental fixes during the change, and fix flaky tests
at the root or remove low-value cases instead of accepting a passing rerun.

### Issue tracker

Issues and specs are tracked in GitHub Issues. See `docs/agents/issue-tracker.md`.

### Product messages

Put product messages in `src/i18n/messages/<locale>/<feature>.json`. Add the
source message in `zh-Hans` and use its stable key and parameters in code.
Add the same key to all supported locales and run `npm run i18n:check`.
Use the established domain glossary in `CONTEXT.md` when translating.

### Triage labels

Use the five default mattpocock/skills triage labels. See `docs/agents/triage-labels.md`.

### Domain docs

This repository uses a single-context domain documentation layout. See `docs/agents/domain.md`.
