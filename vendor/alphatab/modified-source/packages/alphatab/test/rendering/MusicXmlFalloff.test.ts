import { NoteCloner } from '@coderline/alphatab/generated/model/NoteCloner';
import { LayoutMode } from '@coderline/alphatab/LayoutMode';
import { AlphaSynthMidiFileHandler } from '@coderline/alphatab/midi/AlphaSynthMidiFileHandler';
import { MidiFile } from '@coderline/alphatab/midi/MidiFile';
import { AlphaTabNoteSlideEvent, NoteOnEvent } from '@coderline/alphatab/midi/MidiEvent';
import { MidiFileGenerator } from '@coderline/alphatab/midi/MidiFileGenerator';
import { JsonConverter } from '@coderline/alphatab/model/JsonConverter';
import { MusicFontSymbol } from '@coderline/alphatab/model/MusicFontSymbol';
import type { Score } from '@coderline/alphatab/model/Score';
import { ScoreLoader } from '@coderline/alphatab/importer/ScoreLoader';
import { ScoreRenderer } from '@coderline/alphatab/rendering/ScoreRenderer';
import { Settings } from '@coderline/alphatab/Settings';
import { StaveProfile } from '@coderline/alphatab/StaveProfile';
import { expect, it } from 'vitest';

const mark = '<notations><articulations><scoop/><falloff/></articulations></notations>';
const xml = `<score-partwise version="4.0">
<part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list>
<part id="P"><measure number="1">
<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
<note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type>${mark}</note>
<note><chord/><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
<note print-object="no"><chord/><pitch><step>B</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type>${mark}</note>
<note><pitch><step>A</step><octave>4</octave></pitch><duration>3</duration><type>half</type><dot/></note>
</measure></part></score-partwise>`;

const load = (source: string) => ScoreLoader.loadScoreFromBytes(new TextEncoder().encode(source), new Settings());
const chord = (score: Score) => score.tracks[0].staves[0].bars[0].voices[0].beats[0].notes;

function render(score: Score, layoutMode: LayoutMode): string {
    const settings = new Settings();
    settings.core.engine = 'svg';
    settings.core.enableLazyLoading = false;
    settings.display.staveProfile = StaveProfile.Score;
    settings.display.layoutMode = layoutMode;
    const renderer = new ScoreRenderer(settings);
    renderer.width = 800;
    let svg = '';
    renderer.partialRenderFinished.on(e => {
        if (typeof e.renderResult === 'string') {
            svg += e.renderResult;
        }
    });
    renderer.error.on(error => {
        throw error;
    });
    try {
        renderer.renderScore(score, [0]);
        return svg;
    } finally {
        renderer.destroy();
    }
}

it.each([LayoutMode.Page, LayoutMode.Horizontal])('draws the authored scoop and falloff only on the visible head in layout %s', layout => {
    const marked = JsonConverter.jsonToScore(JsonConverter.scoreToJson(load(xml)));
    const unmarked = load(xml.replaceAll(mark, ''));
    const markedSvg = render(marked, layout);
    const unmarkedSvg = render(unmarked, layout);
    for (const symbol of [MusicFontSymbol.BrassScoop, MusicFontSymbol.BrassFallLipShort]) {
        const glyph = `&#${symbol};`;
        expect(markedSvg.split(glyph)).toHaveLength(2);
        expect(unmarkedSvg).not.toContain(glyph);
    }
});

it('preserves per-head display metadata and adds only attack-specific slide data to MIDI', () => {
    const score = load(xml);
    expect(chord(score).map(note => note.isSourceFalloff)).toEqual([true, false, true]);
    expect(chord(score).map(note => note.isSourceScoop)).toEqual([true, false, true]);
    expect(NoteCloner.clone(chord(score)[0]).isSourceFalloff).toBe(true);
    expect(NoteCloner.clone(chord(score)[0]).isSourceScoop).toBe(true);

    const legacy = JSON.parse(JsonConverter.scoreToJson(score), (key, value) =>
        key === 'issourcefalloff' || key === 'issourcescoop' ? undefined : value
    );
    const legacyChord = chord(JsonConverter.jsObjectToScore(legacy));
    expect(legacyChord.map(note => note.isSourceFalloff)).toEqual([false, false, false]);
    expect(legacyChord.map(note => note.isSourceScoop)).toEqual([false, false, false]);

    const synthEvents = (input: Score) => {
        const file = new MidiFile();
        new MidiFileGenerator(input, new Settings(), new AlphaSynthMidiFileHandler(file)).generate();
        return JsonConverter.jsObjectToMidiFile(JsonConverter.midiFileToJsObject(file)).events;
    };
    const events = synthEvents(score);
    const attacks = events.filter(e => e instanceof NoteOnEvent);
    expect(attacks.map(e => e.sourceSlide?.semitones)).toEqual([-2, undefined, -2, undefined]);
    const slides = events.filter(e => e instanceof AlphaTabNoteSlideEvent);
    const first = slides.filter(e => e.slideId === attacks[0].sourceSlide?.id);
    const hidden = slides.filter(e => e.slideId === attacks[2].sourceSlide?.id);
    expect(first.map(e => e.semitones)).toEqual(hidden.map(e => e.semitones));
    expect(first.find(e => e.semitones === 0)?.tick).toBe(307);
    expect(first[first.length - 1]?.semitones).toBe(-2);
    expect(first[first.length - 1]?.tick).toBe(960);
    for (const noteOn of attacks) delete noteOn.sourceSlide;
    expect(events.filter(e => !(e instanceof AlphaTabNoteSlideEvent)))
        .toEqual(synthEvents(load(xml.replaceAll(mark, ''))));
});

it('uses the first and last segments of a tie for one sounding attack', () => {
    const pitch = '<pitch><step>A</step><octave>4</octave></pitch>';
    const note = (type: string, slide: string) => `<note>${pitch}<duration>1</duration><tie type="${type}"/><type>quarter</type>
        <notations><tied type="${type}"/><articulations>${slide}</articulations></notations></note>`;
    const score = load(xml.replace(/<note>[\s\S]*<\/note>/, note('start', '<scoop/>') + note('stop', '<falloff/>')));
    const file = new MidiFile();
    new MidiFileGenerator(score, new Settings(), new AlphaSynthMidiFileHandler(file)).generate();

    const attacks = file.events.filter(e => e instanceof NoteOnEvent);
    const slides = file.events.filter(e => e instanceof AlphaTabNoteSlideEvent);
    expect(attacks).toHaveLength(1);
    expect(slides.every(slide => slide.slideId === attacks[0].sourceSlide?.id)).toBe(true);
    expect(slides.find(e => e.semitones === 0)?.tick).toBe(307);
    expect(slides[16].tick).toBeGreaterThan(960);
    expect(slides[slides.length - 1]).toMatchObject({ tick: 1920, semitones: -2 });
});
