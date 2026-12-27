# Same Page Player

Same Page 私有播放器模块，源码、测试和构建均由本仓库维护。 `./format` has no browser/audio dependency and performs bounded XML/MXL admission. `./engine` preserves the existing MusicXML timing and dynamics corrections. The main export provides an owned playback session.

Hosts supply bytes and a container, own authentication/navigation and dispose the session on scope changes. No private scores, room configuration or credentials are included. Install alphaTab's matching Vite plugin in browser hosts to copy fonts/soundfonts and bundle workers; configure lazy loading and PWA exclusions in the host.

MXL collections support one flat `opus` root selected by `META-INF/container.xml`,
with one title and ordered `score` elements using XLink `href` paths to complete
`score-partwise` files in the same package. External URLs, fragments, encoded or
parent-relative paths, `xml:base`, nested Opus and `opus-link` are rejected.
Multiple container rootfiles are alternatives; they are not a collection playlist.
The existing 256 ZIP-entry, 20 MiB and 100000-note admission limits apply to the
whole collection; the 15-part limit applies independently to each score.

Each score keeps its own model, channels, key, meter, tempo, pickup and native
repeat/jump route. A single shared synthesizer loads the selected score's MIDI;
the document adapter maps its local position and notation bounds into the
ordinary practice session. Score starts begin new notation blocks; ordinary
source print breaks are still ignored. Timeline, locator, source labels and loop
ranges use `piece ordinal-source measure` and qualify repeat visits per piece.
Mix/focus choices belong to the current score and are restored on returning;
tracks in different ensembles are not matched by index or name. Single-score
documents keep the original native renderer and transport path.

Collections retain the global playback route and all score models/MIDI, but one
reusable SVG renderer engraves only the scroll viewport and its nearby scores.
Off-screen scores keep lightweight height placeholders; geometry and SVG are
released when they leave that window. Initial heights are estimates and become
measured as scores are visited, so total scrollbar length can change. A source
measure and screen offset anchor the reading position while those heights change.
Seeking and loop previews prepare their destination score directly, including
positions whose preceding scores have never been engraved. The window and its
anchors use notation coordinates even while the host magnifies the paper.

A font, theme or width change invalidates notation only. The reading score is
reflowed first; off-screen work waits until needed. Changes queued in the same
frame collapse into one update. Source labels and solfege follow the mounted
scores, and canceling a loop preview restores a musical reading anchor rather
than a stale scroll offset. Ordinary single-score rendering remains native.
This does not virtualize the full import/MIDI model or split a single long score
into smaller layout jobs. Initial preparation still grows with source size; an
individual complex score can still block during its synchronous layout. There
is no claim of seamless audio at a MIDI-load boundary or physical iOS acceptance.
Native MusicXML interpretation limits remain, including unsupported jump forms;
successful admission is not musical acceptance. PDF pages still have no mapping
to MusicXML measures. Source bytes, attachment/PDF identity and storage schemas
are unchanged; old clients continue to reject Opus clearly.

Core controls are exercised with independently authored CC0 SATB and piano
samples in `browser-tests/opus-playback.test.mjs`, including different meters,
key/tempo, a pickup, D.C., drag, count-in, cross-score looping, mixes and reflow.
The same browser case uses a 24-score synthetic book to check bounded SVG, distant
seeking, browsing/reflow anchors and canceled loop-preview restoration.

在仓库根目录执行 `npm run build:player` 或 `npm run test:player`。根项目通过 npm workspace 使用本地构建，无需发包或其他产品仓库。alphaTab 保持精确 peer；修改原生引擎见 `../../vendor/alphatab/README.md`。


The engine collects simple numeric MusicXML metronomes and `sound/@tempo` before
import. Beat units and dots become quarter-note BPM; offsets are converted from
the current divisions at the direction cursor, including backup/forward voices.
Explicit sound tempo wins at the same onset, and sound-only automation stays
hidden. Preparation carries this timeline to the engine without rewriting the
original metronome notation. Older prepared payloads use a byte-parser fallback.
Metric modulations, tied units, tempo ranges, pass-specific `sound/@time-only`
and negative out-of-measure onsets
leave that measure's native automation unchanged and require source review.

alphaTab's native metronome glyph uses a quarter note and equivalent BPM. The
source XML retains its original half/dotted beat mark for export and source
inspection; this correction does not provide exact beat-unit glyph rendering.
Validate the actual MIDI tempo timeline, not merely the XML or UI tempo label.
Run `node --experimental-strip-types --test test/musicxml-metronome.test.mjs`
for the focused regressions, then `npm test` and `npm run build`.


For an acoustic-grand-piano track (named Piano / Pianoforte / 钢琴, or the
bounded full label Keyboard reduction (optionally followed by "(for rehearsal only)"), initial GM
program 0 and bank 0), simultaneous voices can represent one physical key.
`createPlaybackApi` installs a public `midiLoad` hook that retains one attack at
the greatest source velocity and holds it until the latest source note-off.
Both written voices and their stems remain in the source and notation model.
Current program and bank controls are evaluated in native event order; other
instruments, tracks, channels and later reattacks are retained. Native control,
bend, rest and end-event order is preserved. Only the normal single-track,
multichannel MIDI generated by AlphaTabApi is adapted. A candidate requiring
repair incurs another MIDI generation pass; ordinary non-piano loads are no-ops.

For playback audits, generate MIDI with `applyTranspositionPitches=false`, then
call `preparePianoPlaybackMidi(score, file, settings)` from `./engine` before
synthesis. Direct native MidiFileGenerator output still contains both written
voices. Native `api.exportAudio` / MIDI download are separate paths and are not
changed by the playback hook. Do not describe those exports as corrected.
Run `node --experimental-strip-types --test test/piano-shared-attacks.test.mjs`
for the pre-synthesis regressions. Actual SONiVOX/AlphaSynth comparisons verified
sample-identical output against the one-attack/longer-hold reference; this is
synthesis evidence, not a claim of human listening or complete score acceptance.


MusicXML `time/@print-object="no"` is respected on the corresponding standard
notation bar/staff through the public `BarStyle` time-signature paint color.
Unnumbered time applies to that part's staves; `time/@number` selects one staff,
including explicit visible overrides. Part IDs are mapped using `part-list`
order (not document part order or instrument names). Preparation carries plain
visibility metadata through Worker/structuredClone; old prepared callers fall
back to their XML bytes. Host source bytes, meter, notes, tempo and tick lookup
are unchanged, and other bar styles are retained.

Visibility collection is a pure XML module; it must not import alphaTab's runtime
entry point into `prepare.worker`. That entry point initializes renderer/synth
Worker protocols on import and can make the host consume an unrelated message
instead of its prepared score. Painting is loaded with the playback engine only.
The actual built preparation Worker and full playback/PDF handoff were verified
in Chromium and WebKit in the Same Page host; Node-only cloning is insufficient
to verify this browser Worker boundary.

The native glyph still reserves layout space. This is a paint correction, not
a new engraving engine. Only the measure containing the explicit hidden time
is changed: native repeated system-start meters elsewhere retain their normal
behavior. Native omission of a later visible redeclaration of the same meter
is not corrected. Non-standard notation profiles, score-timewise, duplicate or
unmappable part/staff/time declarations are outside this correction; ambiguous
measure mappings retain native rendering. Default namespaces are supported;
namespace-prefixed root admission remains subject to the existing native format
detector. Full polymeter support is not added.
Run `node --experimental-strip-types --test test/musicxml-hidden-time.test.mjs`
for actual SVG, serialization, source-byte and exact MIDI/tick regressions.
Gradual text (`cresc.`, `dim.` and their existing supported variants) is inferred
only until the next applicable explicit source dynamic, even when that mark
repeats the current value or contradicts the gradual direction. A directional
mark still supplies the ramp target; an equal/opposite mark stops inference and
restores its source value. Staff/voice resets stay scoped; the existing policy
for one-staff, non-voice-scoped piano dynamics remains part-wide for playback.
Source offsets are honored even between note attacks. Following gradual words
and hairpins retain their existing boundaries. Older direct correction callers
without source-event metadata retain their legacy beat-based behavior. This
changes playback velocities, not printed marks, pitch, rhythm or source bytes.
Run `node --experimental-strip-types --test test/gradual-word-reset.test.mjs`
for actual MIDI regressions, including equal MF, opposite/directional targets,
scoped resets, intervening instructions and offset boundaries.
At one onset, effective dynamics follow the same rule for carried playback,
ramp targets and source-onset restoration: the most specific staff/voice scope
wins, then the last source declaration at equal specificity. Visual beat marks
keep their own staff scope; piano part-wide playback remains separate. Scoped
endpoints preserve the existing shared note-onset grid for ramp interpolation.

Gradual-word inference ignores an immediately negated Italian instruction such
as `non dim.` or `non cresc.`. The original text remains visible and its notes
retain the carried source dynamic; no replacement dynamic or glyph is invented.
Negation applies to the following gradual term, not the whole direction:
`dim. non troppo` and `non troppo dim.` still diminish, and `non dim., cresc.`
still crescendos. This is a bounded lexical rule for `non` directly preceding a
supported gradual term, not a general natural-language or Italian-expression
interpreter. Mixed affirmative instructions retain the existing crescendo
precedence. Run `node --experimental-strip-types --test test/negated-gradual-words.test.mjs` for source-text and actual MIDI controls.

MusicXML wedges retain their source measure, fractional quarter offset, number,
staff and voice before alphaTab direction reordering. Playback marks only note
onsets in the original half-open start/stop span, including a stop inside a held
note; it does not insert rests or move that stop to the next onset. This prevents
an offbeat stop from leaking a gradual velocity change past later explicit
`mf` marks. A continuous change inside an already sounding note still requires
an expression controller and is not synthesized as extra attacks.
For arbitrary nonnumeric MusicXML voice tokens whose imported voice index cannot
be resolved, this recovery conservatively retains native wedge markers instead
of clearing them. It does not claim corrected offbeat playback for those lanes.

Wedge span identity follows its source number, even when a stop omits staff/voice
or is placed on another staff; the start retains playback scope. Concurrent active
reuse of one number is ambiguous and retains the previous native-marker path
rather than inventing unbounded spans.

### Source creator credits

Typed MusicXML composer and arranger credits remain distinct in the rendered
header. alphaTab maps an arranger to its generic `music` field, which otherwise
prints the misleading “Music by” label. The adapter preserves source creator
roles in plain preparation metadata and renders explicit composer/arranger lines.
It leaves lyricist credits and score bytes intact, does not invent a composer,
and retains existing header behavior when no typed arranger is present. Legacy
prepared payloads recover the metadata from their XML bytes. This display change
does not alter notes, channels, tempo or MIDI events.

### Relative metronome playback

Simple source metronome equalities such as dotted-half = whole scale the preceding
quarter tempo by the right/left beat-unit lengths. Resolution follows global
written measure/onset order, deduplicates simultaneous part copies, and gives an
explicit same-onset `sound tempo` precedence. The existing opening default 120 is
playback policy, not a source metronome. Derived numeric BPM values are hidden so
that an equality does not invent a printed number. Tied-unit/tuplet/range and
pass-specific marks retain native fallback; an unknown carried tempo cannot seed
a later relative mark until a new supported absolute tempo establishes it.
When an explicit playback `sound tempo` differs from all printed numeric marks at
the same onset, its winning value is hidden instead of being printed as source.
This also hides the original printed number in the current native numeric-tempo
renderer. Source numeric marks and equalities still need an independent display
layer; playback correctness here is not a claim of complete visual preservation.

### Ties and alternate endings

1.9 matches ties by pitch and voice and combines alternate endings across parts. Pass through the original markers. Keep the compatibility fix for ties whose destination is serialized in an earlier voice. The player accepts old prepared inputs and marks new ones as `direction-timing-v2`.

### Repeated work and movement titles

MusicXML may legally give work-title and movement-title the same text. After
import, an identical nonempty title/subtitle display line is rendered once.
Different headings (including case differences), title-only and movement-only
headers remain distinct as imported. This display correction does not remove
attachment XML fields or change prepared source metadata, score music or MIDI.

### alphaTab 1.9

官方 runtime 与 Vite 插件均固定在 1.9.0。构建、兼容性范围及移除补丁的步骤见[维护说明](../../vendor/alphatab/README.md)。保留公开的 MIDI 同键合并、源力度、速度、首调与练习判断。分遍音符可播放，评分依旧拒绝无法表示的分遍练习。显示采用上游排版，原有的文字字体、括号、符干、跨谱表连梁和力度标记位置可能变化。
