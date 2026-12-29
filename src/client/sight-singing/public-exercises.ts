import bachPhrase from './bwv253.musicxml?raw';

export const publicExercises = [
  { id: 'steps', title: 'publicSteps', xml: drill(['CDED', 'EDC-']) },
  { id: 'thirds', title: 'publicThirds', xml: drill(['CEGE', 'FDG-', 'ECFD', 'EDC-']) },
  { id: 'eighths', title: 'publicEighths', xml: drill(['CdeGE', 'FgaG-', 'AECge', 'FdeC-']) },
  { id: 'bach-253', title: 'publicBach253', xml: new TextEncoder().encode(bachPhrase) },
] as const;

// Original Same Page drills. Each string is one 4/4 bar.
// Uppercase = quarter, lowercase = eighth, - extends a quarter.
function drill(bars: readonly string[]) {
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
