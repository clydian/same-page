import type { AppMessageKey } from "../../i18n";
import openTermNames from "./open-term-names.json";

export const glossaryCategories = ["notation", "tempo", "dynamics", "expression", "structure", "voices"] as const;
type Category = (typeof glossaryCategories)[number];
type EntryId = AppMessageKey<"glossary"> extends infer Key
  ? Key extends `terms.${infer Id}` ? Id : never
  : never;

const terms = [
  ["ritardando", "ritardando", ["rit.", "ritard.", "临时渐慢", "臨時漸慢"], "tempo", "it"],
  ["aTempo", "a tempo", [], "tempo", "it"],
  ["rallentando", "rallentando", ["rall.", "临时渐慢", "臨時漸慢"], "tempo", "it"],
  ["ritenuto", "ritenuto", ["riten.", "rit."], "tempo", "it"],
  ["accelerando", "accelerando", ["accel."], "tempo", "it"],
  ["tempoPrimo", "tempo primo", ["tempo I", "tempo 1", "tempo I°"], "tempo", "it"],
  ["listessoTempo", "l’istesso tempo", ["lo stesso tempo"], "tempo", "it"],
  ["andante", "andante", ["gehend"], "tempo", "it"],
  ["allegro", "allegro", [], "tempo", "it"],
  ["moderato", "moderato", [], "tempo", "it"],
  ["adagio", "adagio", [], "tempo", "it"],
  ["vivace", "vivace", ["vivo"], "tempo", "it"],
  ["presto", "presto", [], "tempo", "it"],
  ["largo", "largo", [], "tempo", "it"],
  ["lento", "lento", ["slowly", "慢速"], "tempo", "it"],
  ["andantino", "andantino", [], "tempo", "it"],
  ["allegretto", "allegretto", [], "tempo", "it"],
  ["grave", "grave", [], "tempo", "it"],
  ["menoMosso", "meno mosso", ["a little slower", "somewhat slower", "或稍慢"], "tempo", "it"],
  ["piuMosso", "più mosso", [], "tempo", "it"],
  ["rubato", "rubato", ["tempo rubato"], "tempo", "it"],
  ["allargando", "allargando", ["allarg."], "tempo", "it"],
  ["stringendo", "stringendo", ["string."], "tempo", "it"],
  ["conMoto", "con moto", [], "tempo", "it"],
  ["librement", "librement", [], "tempo", "fr"],
  ["modere", "modéré", [], "tempo", "fr"],
  ["anime", "animé", [], "tempo", "fr"],
  ["tresLent", "très lent", [], "tempo", "fr"],
  ["lebhaft", "lebhaft", [], "tempo", "de"],
  ["maessig", "mäßig", ["mässig", "maessig"], "tempo", "de"],
  ["langsam", "langsam", [], "tempo", "de"],
  ["withMotion", "with motion", [], "tempo", "en"],
  ["freely", "freely", [], "tempo", "en"],
  ["larghetto", "larghetto", [], "tempo", "it"],
  ["adLibitum", "ad libitum", ["ad lib.", "ad-lib", "自由发挥", "自由發揮"], "tempo", "it"],
  ["tempoDiCadenza", "tempo di cadenza", [], "tempo", "it"],
  ["prestissimo", "prestissimo", [], "tempo", "it"],
  ["adagietto", "adagietto", [], "tempo", "it"],
  ["tempoGiusto", "tempo giusto", ["in tempo", "en mesure"], "tempo", "it"],
  ["aPiacere", "a piacere", ["à plaisir"], "tempo", "it"],
  ["aBattuta", "a battuta", [], "tempo", "it"],
  ["affrettando", "affrettando", ["affrett."], "tempo", "it"],
  ["calando", "calando", ["cal."], "tempo", "it"],
  ["comodo", "comodo", ["tempo comodo", "commodo"], "tempo", "it"],
  ["cedez", "cédez", ["cedez"], "tempo", "fr"],
  ["schnell", "schnell", [], "tempo", "de"],
  ["bewegt", "bewegt", [], "tempo", "de"],
  ["enRetenant", "en retenant", [], "tempo", "fr"],
  ["piano", "piano", ["p", "Pno.", "钢琴", "鋼琴"], "dynamics", "it"],
  ["pianissimo", "pianissimo", ["pp", "ppp", "pianississimo"], "dynamics", "it"],
  ["forte", "forte", ["f"], "dynamics", "it"],
  ["fortissimo", "fortissimo", ["ff", "fff", "fortississimo"], "dynamics", "it"],
  ["mezzoPiano", "mezzo piano", ["mp"], "dynamics", "it"],
  ["mezzoForte", "mezzo forte", ["mf"], "dynamics", "it"],
  ["crescendo", "crescendo", ["cresc."], "dynamics", "it"],
  ["diminuendo", "diminuendo", ["dim.", "decrescendo", "decresc."], "dynamics", "it"],
  ["sforzando", "sforzando", ["sforzato", "sfz", "sf"], "dynamics", "it"],
  ["fortepiano", "fortepiano", ["fp"], "dynamics", "it"],
  ["subitoPiano", "subito piano", ["sub. p", "subito p"], "dynamics", "it"],
  ["niente", "niente", ["al niente", "dal niente", "a niente"], "dynamics", "it"],
  ["sottoVoce", "sotto voce", [], "dynamics", "it"],
  ["mezzoFortePiano", "mezzo forte–piano", ["mfp", "mezzo forte piano"], "dynamics", "it"],
  ["rinforzando", "rinforzando", ["rf", "rfz", "rinf."], "dynamics", "it"],
  ["morendo", "morendo", ["mor."], "dynamics", "it"],
  ["smorzando", "smorzando", ["smorz."], "dynamics", "it"],
  ["subito", "subito", ["sub."], "dynamics", "it"],
  ["mezzaVoce", "mezza voce", [], "dynamics", "it"],
  ["legato", "legato", ["leg."], "expression", "it"],
  ["staccato", "staccato", ["stacc."], "expression", "it"],
  ["tenuto", "tenuto", ["ten."], "expression", "it"],
  ["accent", "accent", [], "expression", "en"],
  ["marcato", "marcato", ["marc."], "expression", "it"],
  ["maestoso", "maestoso", [], "expression", "it"],
  ["fermata", "fermata", ["pause", "point d’orgue", "Fermate"], "expression", "it"],
  ["breathMark", "breath mark", ["breath", "Atemzeichen", "virgule"], "expression", "en"],
  ["caesura", "caesura", ["cæsura", "cesura", "Zäsur"], "expression", "en"],
  ["cantabile", "cantabile", [], "expression", "it"],
  ["dolce", "dolce", ["dolcemente"], "expression", "it"],
  ["espressivo", "espressivo", ["espress.", "espr.", "con espressione", "con gran espressione", "con molto espressione"], "expression", "it"],
  ["sostenuto", "sostenuto", ["sost."], "expression", "it"],
  ["tranquillo", "tranquillo", [], "expression", "it"],
  ["grazioso", "grazioso", [], "expression", "it"],
  ["pocoAPoco", "poco a poco", [], "expression", "it"],
  ["nonTroppo", "non troppo", [], "expression", "it"],
  ["dolceur", "avec douceur", [], "expression", "it"],
  ["lie", "lié", [], "expression", "fr"],
  ["mitAusdruck", "mit Ausdruck", ["ausdrucksvoll"], "expression", "de"],
  ["zart", "zart", [], "expression", "de"],
  ["withFeeling", "with feeling", ["con anima"], "expression", "it"],
  ["brillante", "brillante", [], "expression", "it"],
  ["conSpirito", "con spirito", ["con brio", "brioso"], "expression", "it"],
  ["dolente", "dolente", [], "expression", "it"],
  ["grandioso", "grandioso", [], "expression", "it"],
  ["leggiero", "leggiero", ["leggero"], "expression", "it"],
  ["nonLegato", "non legato", [], "expression", "it"],
  ["molto", "molto", [], "expression", "it"],
  ["poco", "poco", ["un poco", "a little"], "expression", "it"],
  ["sempre", "sempre", [], "expression", "it"],
  ["non", "non", [], "expression", "it"],
  ["slur", "slur", ["连音线", "圆滑线", "連音線", "圓滑線"], "expression", "en"],
  ["tie", "tie", ["tied note", "延音线", "延音線", "延音弧线", "延音弧線"], "expression", "en"],
  ["scoop", "scoop", ["向上滑入", "上滑音"], "expression", "en"],
  ["falloff", "falloff", ["fall off", "下滑收音", "下滑音"], "expression", "en"],
  ["trill", "trill", ["trillo", "tr", "颤音", "顫音"], "expression", "en"],
  ["mordent", "mordent", ["inverted mordent", "mordente", "波音"], "expression", "en"],
  ["tremolo", "tremolo", ["trem.", "震音", "顫動", "颤动"], "expression", "it"],
  ["loco", "loco", [], "expression", "it"],
  ["fullSonority", "with full sonority", ["full sonority", "饱满的共鸣", "飽滿的共鳴"], "expression", "en"],
  ["graceNote", "grace note", ["前倚音", "倚音", "装饰小音符", "裝飾小音符"], "expression", "en"],
  ["generalPause", "general pause", ["G.P.", "GP", "grand pause", "Generalpause", "全休止"], "expression", "en"],
  ["glissando", "glissando", ["gliss.", "滑音"], "expression", "it"],
  ["turn", "turn", ["gruppetto", "回音"], "expression", "en"],
  ["affettuoso", "affettuoso", ["affett.", "affettuosamente"], "expression", "it"],
  ["agitato", "agitato", [], "expression", "it"],
  ["amabile", "amabile", [], "expression", "it"],
  ["appassionato", "appassionato", ["appass."], "expression", "it"],
  ["conFuoco", "con fuoco", [], "expression", "it"],
  ["conForza", "con forza", [], "expression", "it"],
  ["giocoso", "giocoso", [], "expression", "it"],
  ["pesante", "pesante", [], "expression", "it"],
  ["semplice", "semplice", [], "expression", "it"],
  ["simile", "simile", ["sim."], "expression", "it"],
  ["mesto", "mesto", [], "expression", "it"],
  ["misterioso", "misterioso", [], "expression", "it"],
  ["assai", "assai", [], "expression", "it"],
  ["portamento", "portamento", ["port.", "滑接"], "expression", "it"],
  ["allaMarcia", "alla marcia", ["marziale", "march-like"], "expression", "it"],
  ["scherzando", "scherzando", ["scherzoso", "scherz."], "expression", "it"],
  ["zuruckhaltend", "zurückhaltend", [], "expression", "de"],
  ["ben", "ben", ["bene"], "expression", "it"],
  ["attacca", "attacca", ["attacca subito"], "structure", "it"],
  ["daCapo", "da capo", ["D.C."], "structure", "it"],
  ["dalSegno", "dal segno", ["D.S."], "structure", "it"],
  ["fine", "Fine", ["al Fine"], "structure", "it"],
  ["segno", "segno", ["𝄋"], "structure", "it"],
  ["coda", "Coda", ["𝄌", "尾声", "尾聲"], "structure", "it"],
  ["toCoda", "To Coda", ["al Coda"], "structure", "en"],
  ["daCapoFine", "D.C. al Fine", ["da capo al Fine"], "structure", "it"],
  ["dalSegnoFine", "D.S. al Fine", ["dal segno al Fine"], "structure", "it"],
  ["daCapoCoda", "D.C. al Coda", ["da capo al Coda"], "structure", "it"],
  ["dalSegnoCoda", "D.S. al Coda", ["dal segno al Coda"], "structure", "it"],
  ["volta", "volta", ["1st ending", "2nd ending", "1. / 2."], "structure", "it"],
  ["repeat", "repeat", ["repeat sign", "Wiederholung", "reprise"], "structure", "en"],
  ["freeRepeat", "free repeat", ["自由反复", "自由反覆", "repeat freely"], "structure", "en"],
  ["interlude", "interlude", ["间奏", "間奏", "interludio"], "structure", "en"],
  ["barRepeat", "bar repeat", ["measure repeat", "simile sign", "小节反复记号", "小節反覆記號"], "structure", "en"],
  ["finalBarline", "final barline", ["end barline", "终止线", "終止線"], "structure", "en"],
  ["bis", "bis", ["twice", "两遍", "兩遍"], "structure", "it"],
  ["canon", "canon", ["kanon", "round", "卡农", "卡農", "轮唱", "輪唱"], "structure", "en"],
  ["divisi", "divisi", ["div."], "voices", "it"],
  ["unison", "unison", ["unis.", "unisono", "all’unisono", "à l’unisson"], "voices", "en"],
  ["tutti", "tutti", [], "voices", "it"],
  ["solo", "solo", [], "voices", "it"],
  ["soli", "soli", [], "voices", "it"],
  ["aCappella", "a cappella", ["a capella", "a capp.", "无伴奏", "無伴奏", "无伴奏合唱", "無伴奏合唱"], "voices", "it"],
  ["boccaChiusa", "bocca chiusa", ["a bocca chiusa", "bouche fermée", "à bouche fermée", "humming", "hum", "summen"], "voices", "it"],
  ["soprano", "soprano", ["S", "Sop.", "Sopr.", "女高", "女高音"], "voices", "en"],
  ["mezzoSoprano", "mezzo-soprano", ["mezzo soprano", "Mez.", "M.S.", "M", "女中", "女中音"], "voices", "en"],
  ["alto", "alto", ["A", "Alt.", "contralto", "女低", "女低音"], "voices", "en"],
  ["tenor", "tenor", ["T", "Ten.", "男高", "男高音"], "voices", "en"],
  ["baritone", "baritone", ["Bar.", "Baryton", "Bariton", "Br", "男中", "男中音"], "voices", "en"],
  ["bass", "bass", ["B", "Basso", "Basse", "男低", "男低音", "低音"], "voices", "en"],
  ["satb", "SATB", ["S.A.T.B.", "SSA", "SSAA", "SAB", "TTBB", "SATB div."], "voices", "en"],
  ["ossia", "ossia", [], "voices", "it"],
  ["spoken", "spoken", ["parlé", "gesprochen", "念白", "唸白", "说白", "說白"], "voices", "en"],
  ["descant", "descant", ["独立高声部", "加唱高声部", "獨立高聲部"], "voices", "en"],
  ["freeRecitation", "free recitation", ["Freie Rezitation", "自由吟诵", "自由吟誦"], "voices", "en"],
  ["collaVoce", "colla voce", [], "voices", "it"],
  ["melisma", "melisma", ["一字多音", "一音节多音", "一音節多音"], "voices", "en"],
  ["coloratura", "coloratura", ["花腔"], "voices", "en"],
  ["messaDiVoce", "messa di voce", [], "voices", "it"],
  ["recitativo", "recitativo", ["recitative", "récitatif", "宣叙调", "宣敘調"], "voices", "it"],
  ["countertenor", "countertenor", ["高男高音", "假声男高音", "高男聲"], "voices", "en"],
  ["aDue", "a due", ["a 2", "a2"], "voices", "it"],
  ["aPrimaVista", "a prima vista", ["sight-reading", "sight singing", "视唱", "視唱"], "voices", "it"],
  ["collaParte", "colla parte", [], "voices", "it"],
  ["arpeggio", "arpeggio", ["arp.", "琶音"], "notation", "it"],
  ["octaveSign", "octave sign", ["8va", "8vb", "ottava", "八度记号", "八度記號"], "notation", "en"],
  ["upbeat", "upbeat", ["anacrusis", "pickup", "pickup measure", "弱起", "弱起小节", "弱起小節"], "notation", "en"],
  ["triplet", "triplet", ["三连音", "三連音"], "notation", "en"],
  ["commonTime", "common time", ["4/4", "四四拍", "四分之四拍"], "notation", "en"],
  ["cutTime", "cut time", ["alla breve", "2/2", "二二拍", "二分之二拍"], "notation", "en"],
  ["threeFour", "3/4 time", ["3/4", "三四拍", "四分之三拍"], "notation", "en"],
  ["sixEight", "6/8 time", ["6/8", "六八拍", "八分之六拍"], "notation", "en"],
  ["keySignature", "key signature", ["调号", "調號"], "notation", "en"],
  ["trebleClef", "treble clef", ["G clef", "𝄞", "高音谱号", "高音譜號"], "notation", "en"],
  ["bassClef", "bass clef", ["F clef", "𝄢", "低音谱号", "低音譜號"], "notation", "en"],
  ["altoClef", "alto clef", ["𝄡", "中音谱号", "中音譜號"], "notation", "en"],
  ["tenorClef", "tenor clef", ["𝄡", "次中音谱号", "次中音譜號"], "notation", "en"],
  ["octaveClef", "octave clef", ["八度谱号", "八度譜號", "treble clef with 8 below"], "notation", "en"],
  ["sharp", "sharp", ["♯", "升号", "升記號"], "notation", "en"],
  ["flat", "flat", ["♭", "降号", "降記號"], "notation", "en"],
  ["natural", "natural", ["♮", "还原号", "還原記號"], "notation", "en"],
  ["dottedNote", "dotted note", ["附点音符", "附點音符"], "notation", "en"],
  ["ledgerLine", "ledger line", ["加线", "加線"], "notation", "en"],
] as const satisfies readonly (readonly [
  id: EntryId, term: string, aliases: readonly string[], category: Category,
  language: "it" | "fr" | "de" | "en",
])[];

export function normalizeGlossaryText(value: string) {
  return value.normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/ß/g, "ss").replace(/æ/g, "ae").replace(/œ/g, "oe")
    .replace(/\b([a-z])\.\s*(?=[a-z]\b)/g, "$1")
    .replace(/[.]/g, "")
    .replace(/[’']/g, " ")
    .replace(/[^\p{L}\p{N}\p{S}]+/gu, " ")
    .trim();
}

const importedNames: Partial<Record<EntryId, string[]>> = openTermNames;
const alphabet = new Intl.Collator("en", { sensitivity: "base", ignorePunctuation: true });

export const glossaryEntries = terms.map(([id, term, aliases, category, language]) => ({
  id, term, category, language,
  displayAliases: aliases.filter(alias => !/\p{Script=Han}/u.test(alias)),
  searchableTerms: [term, ...aliases].map(normalizeGlossaryText),
  translations: (importedNames[id] ?? []).map(normalizeGlossaryText),
})).sort((a, b) => alphabet.compare(a.term, b.term));

type GlossaryEntry = (typeof glossaryEntries)[number];

const termIndex = new Map<string, Set<EntryId>>();
let longestTerm = 1;
for (const entry of glossaryEntries) {
  for (const term of [...entry.searchableTerms, ...entry.translations]) {
    const ids = termIndex.get(term) ?? new Set<EntryId>();
    ids.add(entry.id);
    termIndex.set(term, ids);
    longestTerm = Math.max(longestTerm, term.split(" ").length);
  }
}

const conjunctions = new Set(["e", "ed", "and", "et", "und"]);

function notationMatches(query: string) {
  const exact = termIndex.get(query);
  if (exact) return exact;

  // Read compounds such as “poco a poco cresc.” from left to right, keeping
  // multi-word terms together and requiring a match for the entire marking.
  const words = query.split(" ");
  const result = new Set<EntryId>();
  let start = 0;
  while (start < words.length) {
    let end = Math.min(start + longestTerm, words.length);
    let ids = termIndex.get(words.slice(start, end).join(" "));
    while (!ids && end - start > 1) {
      end -= 1;
      ids = termIndex.get(words.slice(start, end).join(" "));
    }
    if (!ids) return undefined;
    for (const id of ids) result.add(id);
    start = end;
    if (start + 1 < words.length && conjunctions.has(words[start])) start += 1;
  }
  return result;
}

export function searchGlossary<Entry extends GlossaryEntry & { searchableDescription: string }>(
  entries: readonly Entry[], input: string,
) {
  const query = normalizeGlossaryText(input);
  if (!query) return entries;
  // Voice initials (A, S, T, B) also start many names. Keep single-letter
  // dynamics p/f and complete markings such as "rall. al Fine" unambiguous.
  const initial = /^[a-z]$/.test(query);
  const compact = query.replaceAll(" ", "");
  const notation = notationMatches(query) ?? termIndex.get(compact);
  if (notation && (!initial || query === "p" || query === "f")) {
    return entries.filter(entry => notation.has(entry.id));
  }

  const short = /^[a-z]{1,2}$/.test(compact);
  const joined = /^[a-z]{3,}$/.test(compact);
  // Each entry lands in its best group, retaining alphabetical order within it.
  const wholeWords: Entry[] = [], prefixes: Entry[] = [];
  const fragments: Entry[] = [], translations: Entry[] = [];
  for (const entry of entries) {
    const names = entry.searchableTerms;
    if (notation?.has(entry.id)) wholeWords.push(entry);
    else if (initial) {
      if (names[0].startsWith(query)) prefixes.push(entry);
    } else if (names.some(name => ` ${name} `.includes(` ${query} `))) {
      wholeWords.push(entry);
    } else if (names.some(name => ` ${name}`.includes(` ${query}`)
      || (joined && name.replaceAll(" ", "").startsWith(compact)))) {
      prefixes.push(entry);
    } else if (!short && names.some(name => name.includes(query))) {
      fragments.push(entry);
    } else if (!short && entry.translations.some(name => name.includes(query))) {
      translations.push(entry);
    }
  }
  const matches = [...wholeWords, ...prefixes, ...fragments, ...translations];
  if (matches.length || short) return matches;

  return entries.filter(entry => /[a-z]/.test(query)
    ? ` ${entry.searchableDescription}`.includes(` ${query}`)
    : entry.searchableDescription.includes(query));
}
