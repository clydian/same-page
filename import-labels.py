from pathlib import Path
from collections import defaultdict
import csv, json, re, sys, unicodedata

folder = Path(__file__).resolve().parent
repo = Path(sys.argv[1]).resolve()
mappings = '''
aTempo:a-tempo accelerando:accelerando accent:accent adagio:adagio allegretto:allegretto
allegro:allegro altoClef:alto-clef andante:andante andantino:andantino arpeggio:arpeggio
barRepeat:bar-repeat bassClef:bass-clef breathMark:breath-mark coda:coda commonTime:common-time
crescendo:crescendo cutTime:cut-time daCapo:da-capo-d-c dalSegno:dal-segno-d-s
diminuendo:decrescendo dottedNote:dotted-note fermata:fermata finalBarline:final-barline
fine:fine flat:flat forte:forte-f generalPause:general-pause glissando:glissando
grave:grave keySignature:key-signature larghetto:larghetto largo:largo ledgerLine:ledger-line
marcato:marcato mezzoForte:mezzo-forte-mf moderato:moderato mordent:mordent natural:natural
octaveClef:octave-clef octaveSign:octave-sign-8va pianissimo:pianissimo-pp piano:piano-p
prestissimo:prestissimo presto:presto repeat:repeat-sign ritardando:ritardando rubato:rubato
sforzando:sforzato-sf-sfz sharp:sharp sixEight:6-8-time staccato:staccato tenorClef:tenor-clef
tenuto:tenuto threeFour:3-4-time tie:tie trill:trill triplet:triplet trebleClef:treble-clef
turn:turn upbeat:upbeat vivace:vivace volta:first-and-second-ending
'''
term_ids = {'terms/'+value: key for key,value in (mapping.split(':') for mapping in mappings.split())}
locales = {'zh-Hans','zh-Hant','en','de','fr','it','es','pt','ja','ko'}
# These records conflate the shape of a slur with the musical meaning of a tie.
excluded = {('terms/tie','zh-Hans'),('terms/tie','zh-Hant')}
# This particular translation names the recurring material, not the barline sign.
excluded.add(('terms/repeat-sign','it'))
# German b denotes B-flat rather than the general flat sign.
excluded.add(('terms/flat','de'))

def normalize(value):
    value=''.join(c for c in unicodedata.normalize('NFKD',value.casefold()) if not unicodedata.combining(c))
    value=re.sub(r'\b([a-z])\.\s*(?=[a-z]\b)',r'\1',value).replace('.','')
    return ' '.join(re.sub(r'[^\w ]+',' ',value).split())

existing={}
text=(repo/'src/client/music-glossary/glossary-entries.ts').read_text().split('const terms = [\n',1)[1].split('\n] as const',1)[0]
for line in text.splitlines():
    key, title, aliases, *_ = json.loads(line.strip().rstrip(','))
    existing[key] = {normalize(name) for name in [title, *aliases]}
names=defaultdict(list)
with (folder/'anotona.csv').open() as handle:
    for row in csv.DictReader(handle):
        concept,locale,term = row['concept_id'],row['lang'],row['term']
        if concept not in term_ids or locale not in locales or (concept,locale) in excluded:
            continue
        key=term_ids[concept]
        word=normalize(term)
        if word and word not in existing[key]:
            existing[key].add(word)
            names[key].append(term)
result={key:names[key] for key in sorted(names)}
print(json.dumps(result, ensure_ascii=False, indent=2))
