export function chordFixture(partNames = ['Soprano', 'Piano']) {
  const notes = (pitches, duration, type, staff, dots = 0) => pitches.map(([step, octave, alter], index) =>
    `<note>${index ? '<chord/>' : ''}<pitch><step>${step}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${octave}</octave></pitch><duration>${duration}</duration><voice>${staff}</voice><type>${type}</type>${'<dot/>'.repeat(dots)}<staff>${staff}</staff></note>`).join('');
  const attributes = '<divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time>';
  const staves = '<staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef>';
  const tempo = '<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>40</per-minute></metronome></direction-type><sound tempo="40"/></direction>';
  const voices = {
    Soprano: [notes([['E', 5]], 4, 'whole', 1), notes([['G', 5]], 4, 'whole', 1)],
    Piano: [
      notes([['C', 5], ['E', 5], ['G', 5]], 4, 'whole', 1) + '<backup><duration>4</duration></backup>' + notes([['C', 3], ['G', 3]], 4, 'whole', 2),
      notes([['D', 5], ['F', 5], ['A', 5]], 2, 'half', 1) + notes([['E', 5], ['F', 5], ['B', 5]], 1, 'quarter', 1) + notes([['F', 5, 1], ['A', 5]], 1, 'quarter', 1) +
      '<backup><duration>4</duration></backup>' + notes([['C', 3], ['E', 3]], 3, 'half', 2, 1) + notes([['G', 3]], 1, 'quarter', 2),
    ],
  };
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><work><work-title>数字混合谱测试</work-title></work><part-list>${partNames.map((name, index) => `<score-part id="P${index + 1}"><part-name>${name}</part-name></score-part>`).join('')}</part-list>${partNames.map((name, index) => `<part id="P${index + 1}"><measure number="1"><attributes>${attributes}${name === 'Piano' ? staves : '<clef><sign>G</sign><line>2</line></clef>'}</attributes>${tempo}${voices[name][0]}</measure><measure number="2">${voices[name][1]}</measure></part>`).join('')}</score-partwise>`);
}

export function accidentalFixture() {
  const quarter = (step, alter = 0, accidental = '', chord = false) =>
    `<note>${chord ? '<chord/>' : ''}<pitch><step>${step}</step><alter>${alter}</alter><octave>4</octave></pitch><duration>1</duration><type>quarter</type>${accidental ? `<accidental>${accidental}</accidental>` : ''}</note>`;
  const key = fifths => `<key><fifths>${fifths}</fifths></key>`;
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <work><work-title>临时变音测试</work-title></work>
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions>${key(0)}<time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      ${quarter('E')}${quarter('F', 1, 'sharp')}${quarter('F', 0, 'natural')}${quarter('F', 1, 'sharp')}${quarter('A', 0, '', true)}
    </measure>
    <measure number="2">
      <attributes>${key(2)}</attributes>
      ${quarter('F', 1)}${quarter('F', 0, 'natural')}${quarter('F')}${quarter('F', 1, 'sharp')}
    </measure>
  </part>
</score-partwise>`);
}
