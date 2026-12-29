// Original one-voice drills written for Same Page. No imported editions or recordings.
// Each string is one 4/4 bar. Uppercase = quarter, lowercase = eighth, - extends a quarter.
// Rendering, reference playback and scoring all use the same MusicXML.
export const publicExercises = [
  { id: 'steps', title: 'publicSteps', bars: ['CDED', 'EDC-'] },
  { id: 'thirds', title: 'publicThirds', bars: ['CEGE', 'FDG-', 'ECFD', 'EDC-'] },
  { id: 'eighths', title: 'publicEighths', bars: ['CdeGE', 'FgaG-', 'AECge', 'FdeC-'] },
] as const;

export function exerciseXml(bars: readonly string[]) {
  const measures = bars.map((bar, index) => {
    const notes = bar.match(/[A-G]-?|[a-g]/g)?.map(token => {
      const step = token[0]!.toUpperCase();
      const duration = token.endsWith('-') ? 4 : token === step ? 2 : 1;
      const type = duration === 4 ? 'half' : duration === 2 ? 'quarter' : 'eighth';
      return `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>${duration}</duration><type>${type}</type></note>`;
    }).join('');
    return `<measure number="${index + 1}">${index === 0 ? `
      <attributes><divisions>2</divisions><key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef>
      </attributes><direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>84</per-minute></metronome></direction-type><sound tempo="84"/></direction>` : ''}${notes}</measure>`;
  });
  return new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?>
    <score-partwise version="3.1">
      <part-list><score-part id="P1"><part-name>Voice</part-name></score-part></part-list>
      <part id="P1">${measures.join('')}</part>
    </score-partwise>`);
}
