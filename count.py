"""Count distinct scores with visible markings. Requires only Python stdlib."""
from collections import Counter
from pathlib import Path
from xml.etree import ElementTree as ET
import csv
import hashlib
import json
import re
import sys
import unicodedata

scratch = Path(__file__).resolve().parent
terms = scratch / 'terms.tsv'
alias_to_terms = {}
for row in terms.read_text().splitlines():
    if '|' not in row:
        continue
    key, term, aliases, *_ = row.split('|')
    for name in [term, *(aliases.split(', ') if aliases else [])]:
        alias_to_terms.setdefault(name, set()).add(key)

def normalize(text):
    text = ''.join(c for c in unicodedata.normalize('NFKD', text.casefold()) if not unicodedata.combining(c))
    text = re.sub(r"\b([a-z])\.\s*(?=[a-z]\b)", r"\1", text)
    text = re.sub(r"[^\w ]+", " ", text.replace('.', ''))
    return ' '.join(text.split())

aliases = {}
for name, matches in alias_to_terms.items():
    aliases.setdefault(normalize(name), set()).update(matches)
# Skip single-letter and numeric text aliases: pitch names, verse numbers and
# vocal initials are indistinguishable here. Printed dynamics tags are counted.
aliases = {name: matches for name, matches in aliases.items() if len(name) > 1 and not name[0].isdigit()}
# Explicitly reviewed compound directions occurring in these editions.
phrases = {
    'allegro vivo': {'allegro', 'vivace'},
    'poco accelerando': {'accelerando'},
    'moderato espressivo': {'moderato', 'espressivo'},
    'piu lento': {'lento'},
    'full a tempo': {'aTempo'},
    'soprano solo': {'soprano', 'solo'},
    'tutti coro': {'tutti'},
    'allegro moderato': {'allegro', 'moderato'},
    'al fine': {'fine'},
    'molto cresc': {'crescendo'},
    'andante maestoso': {'andante', 'maestoso'},
    'allegro gioviale': {'allegro'},
    'semper dim': {'diminuendo'},
    'e rall': {'rallentando'},
}
symbols = {
    'fermata': 'fermata', 'breath-mark': 'breathMark', 'caesura': 'caesura',
    'tenuto': 'tenuto', 'staccato': 'staccato', 'accent': 'accent', 'strong-accent': 'marcato',
    'repeat': 'repeat', 'ending': 'volta', 'segno': 'segno', 'coda': 'coda',
    'slur': 'slur', 'tied': 'tie', 'scoop': 'scoop', 'falloff': 'falloff',
    'trill-mark': 'trill', 'mordent': 'mordent', 'inverted-mordent': 'mordent',
    'tremolo': 'tremolo', 'grace': 'graceNote', 'arpeggiate': 'arpeggio',
    'glissando': 'glissando', 'turn': 'turn', 'inverted-turn': 'turn', 'dot': 'dottedNote',
}
dynamics = {
    'p': 'piano', 'pp': 'pianissimo', 'ppp': 'pianissimo', 'pppp': 'pianissimo',
    'mp': 'mezzoPiano', 'mf': 'mezzoForte', 'f': 'forte', 'ff': 'fortissimo',
    'fff': 'fortissimo', 'ffff': 'fortissimo', 'fp': 'fortepiano',
    'sf': 'sforzando', 'sfz': 'sforzando', 'fz': 'sforzando',
    'rf': 'rinforzando', 'rfz': 'rinforzando',
}

clefs = {('G','2'):'trebleClef', ('F','4'):'bassClef', ('C','3'):'altoClef', ('C','4'):'tenorClef'}
meters = {('4','4'):'commonTime', ('2','2'):'cutTime', ('3','4'):'threeFour', ('6','8'):'sixEight'}
accidentals = {'sharp':'sharp', 'flat':'flat', 'natural':'natural'}

def scan(score, metadata):
    found_words, found_dynamics, found_symbols = set(), set(), set()
    ambiguous, sound_attributes, visible_words = set(), set(), set()
    labels = {normalize(node.text or '') for path in (
        'work/work-title', 'movement-title', 'identification/creator', 'credit/credit-words',
    ) for node in score.findall(path)}
    labels.update(normalize(metadata[field]) for field in ('song_title', 'cpdl_source_title', 'editor') if field in metadata)

    def inspect(node, visible=True, direction=None):
        if node.tag in {'credit', 'work', 'identification', 'movement-title', 'part-list', 'lyric'}:
            return
        visible = visible and node.get('print-object') != 'no'
        if node.tag == 'direction':
            direction = node
        if node.tag == 'sound':
            siblings = [] if direction is None else [
                item for kind in direction.findall('direction-type') if kind.get('print-object') != 'no'
                for item in kind if item.get('print-object') != 'no'
            ]
            if 'tempo' in node.attrib and not (visible and any(x.tag in {'words', 'metronome'} for x in siblings)):
                sound_attributes.add('tempo')
            if 'dynamics' in node.attrib and not (visible and any(x.tag in {'words', 'dynamics', 'wedge'} for x in siblings)):
                sound_attributes.add('dynamics')
            return
        if visible and node.tag == 'words':
            visible_words.add('words')
            text = normalize(''.join(node.itertext()))
            if text not in labels:
                matches = phrases.get(text, aliases.get(text, set()))
                if text == 'poco rit':
                    matches = aliases['rit']
                if len(matches) > 1 and text not in phrases:
                    ambiguous.add('rit' if text == 'poco rit' else text)
                else:
                    found_words.update(matches)
        if visible and node.tag == 'dynamics':
            for child in node:
                if child.get('print-object') == 'no':
                    continue
                if child.tag in dynamics:
                    found_dynamics.add(dynamics[child.tag])
                elif child.tag == 'other-dynamics':
                    found_dynamics.update(aliases.get(normalize(child.text or ''), set()))
        if visible and node.tag in symbols:
            found_symbols.add(symbols[node.tag])
        if visible:
            key = None
            if node.tag == 'clef':
                key = clefs.get((node.findtext('sign'), node.findtext('line')))
                if node.findtext('clef-octave-change') in {'1','-1','2','-2'}:
                    found_symbols.add('octaveClef')
            elif node.tag == 'time':
                key = meters.get((node.findtext('beats'), node.findtext('beat-type')))
            elif node.tag == 'key' and node.findtext('fifths', '0') != '0':
                key = 'keySignature'
            elif node.tag == 'accidental':
                key = accidentals.get(node.text)
            elif node.tag == 'octave-shift' and node.get('type') in {'up','down'}:
                key = 'octaveSign'
            elif node.tag == 'bar-style' and node.text == 'light-heavy':
                key = 'finalBarline'
            elif node.tag == 'measure-repeat' and node.get('type') == 'start':
                key = 'barRepeat'
            elif node.tag == 'note' and node.findtext('time-modification/actual-notes') == '3' and node.findtext('time-modification/normal-notes') == '2':
                if any(mark.get('print-object') != 'no' for mark in node.findall('notations/tuplet')):
                    key = 'triplet'
            if key is not None:
                found_symbols.add(key)
        if visible and node.tag == 'wedge':
            if node.get('type') in {'crescendo', 'diminuendo'}:
                found_symbols.add(node.get('type'))
            if node.get('niente') == 'yes':
                found_symbols.add('niente')
        for child in node:
            inspect(child, visible, direction)

    inspect(score)
    return found_words, found_dynamics, found_symbols, ambiguous, sound_attributes, visible_words

def aggregate(records):
    counts, words, dynamic_marks, symbols, ambiguities, playback = (Counter() for _ in range(6))
    coverage = Counter()
    for sources in records.values():
        source_sets = [set().union(*(source[i] for source in sources)) for i in range(6)]
        word_terms, dynamics_terms, symbol_terms, ambiguous, sound, visible = source_sets
        counts.update(word_terms | dynamics_terms | symbol_terms)
        for counter, values in zip((words, dynamic_marks, symbols, ambiguities, playback), source_sets):
            counter.update(values)
        coverage.update(key for key, values in (('hasMatchedWords', word_terms), ('hasDynamics', dynamics_terms),
                                                 ('hasSymbols', symbol_terms), ('hasVisibleWords', visible)) if values)
    return {
        'scores': len(records), 'counts': dict(sorted(counts.items())),
        'matchedWords': words, 'printedDynamics': dynamic_marks, 'otherSymbols': symbols,
        'ambiguousWords': ambiguities, 'soundWithoutVisiblePair': playback, 'coverage': coverage,
    }

def note_fingerprint(score):
    # Excludes headers, layout and text, so identical musical streams with
    # different file bytes do not count as two works.
    parts = []
    for part in score.findall('part'):
        notes = []
        for measure in part.findall('measure'):
            divisions = measure.findtext('attributes/divisions')
            if divisions:
                notes.append(('divisions', divisions))
            for note in measure.findall('note'):
                notes.append(tuple(note.findtext(path, '') for path in (
                    'pitch/step', 'pitch/alter', 'pitch/octave', 'duration', 'voice',
                )))
        parts.append(tuple(notes))
    return hashlib.sha256(repr(sorted(parts)).encode()).hexdigest()

with (scratch/'paw/rights/source_rights_manifest.csv').open() as handle:
    source_rows = [row for row in csv.DictReader(handle) if row['rights_review_status'] in {
        'redistributable_cpdl_terms', 'public_domain_marker',
    }]
paw = {}
editions, titles, fingerprints = {}, {}, {}
for row in source_rows:
    song_id = row['song_id']
    score = ET.parse(scratch/'paw-xml'/f'{song_id}.xml').getroot()
    work = row['cpdl_work_page']
    title = normalize(score.findtext('work/work-title') or score.findtext('movement-title') or '')
    composer = normalize(' '.join(e.text or '' for e in score.findall('identification/creator') if e.get('type') == 'composer'))
    fingerprint = note_fingerprint(score)
    matches = {editions.get(work), fingerprints.get(fingerprint), titles.get((title, composer))}
    matches.discard(None)
    if len(matches) > 1:
        raise ValueError(f'Ambiguous work identity for ID {song_id}')
    key = next(iter(matches), song_id)
    editions[work] = key
    fingerprints[fingerprint] = key
    if title and composer:
        titles[(title, composer)] = key
    paw.setdefault(key, []).append(scan(score, row))

bach = {}
for file in sorted((scratch/'bach/musicXML').glob('*.musicxml')):
    score = ET.parse(file).getroot()
    bach[file.stem] = [scan(score, {})]

statistics = {'PawChorale': aggregate(paw), 'BachDiagnostic': aggregate(bach)}
statistics['PawChorale']['xmlFiles'] = len(source_rows)
statistics['PawChorale']['editionLicenses'] = Counter(row['edition_license'] for row in source_rows)
print(json.dumps(statistics, indent=2, ensure_ascii=False, sort_keys=True))
if len(sys.argv) > 1:
    output = Path(sys.argv[1])
    summary = statistics['PawChorale']
    content = {'scores': summary['scores'], 'counts': summary['counts']}
    output.write_text(json.dumps(content, indent=2, ensure_ascii=False) + '\n')
