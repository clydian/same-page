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

export function focusedSolfegeFixture() {
  const note = (step, octave, { alter = 0, accidental, voice = 1, duration = 1, chord = false } = {}) =>
    `<note>${chord ? '<chord/>' : ''}<pitch><step>${step}</step><alter>${alter}</alter><octave>${octave}</octave></pitch><duration>${duration}</duration><voice>${voice}</voice><type>${duration === 2 ? 'half' : 'quarter'}</type>${accidental ? `<accidental>${accidental}</accidental>` : ''}</note>`;
  const n = (step, options) => note(step, 4, options);
  const hiddenRest = duration => `<note print-object="no"><rest/><duration>${duration}</duration><voice>2</voice><type>${duration === 2 ? 'half' : 'quarter'}</type></note>`;
  const key = fifths => `<key><fifths>${fifths}</fifths></key>`;
  const attributes = `<attributes><divisions>1</divisions>${key(0)}<time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>`;
  const part = (id, measures) => `<part id="${id}">${measures.map((music, index) => `<measure number="${index + 1}">${index ? '' : attributes}${music}</measure>`).join('')}</part>`;
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0"><work><work-title>分部与跳进 · 合成谱例</work-title></work>
<part-list>
  <score-part id="P1"><part-name>Soprano</part-name></score-part>
  <score-part id="P2"><part-name>Piano</part-name></score-part>
  <score-part id="P3"><part-name>Line X</part-name></score-part>
</part-list>
${part('P1', [
    n('C') + n('G') + n('C') + n('C') + n('E', { chord: true }) + '<backup><duration>4</duration></backup>' + hiddenRest(1) + n('A', { voice: 2 }) + hiddenRest(2),
    n('C') + n('A', { chord: true }) + n('F', { alter: 1, accidental: 'sharp', duration: 2 }) + n('G', { chord: true, duration: 2 }) + n('F', { accidental: 'natural' }),
    `<attributes>${key(1)}</attributes>` + n('F', { alter: 1 }) + note('C', 5) + note('E', 5) + note('G', 3),
  ])}
${part('P2', [note('C', 3) + n('C') + n('G') + n('G'), n('G').repeat(4), n('G').repeat(4)])}
${part('P3', [n('E') + note('C', 5) + note('C', 5) + note('C', 5), note('C', 5).repeat(4), note('C', 5).repeat(4)])}
</score-partwise>`);
}

export function scrollingSolfegeFixture() {
  const quarter = (step, voice = 1, sharp = false) => `<note><pitch><step>${step}</step>${sharp ? '<alter>1</alter>' : ''}<octave>4</octave></pitch><duration>1</duration><voice>${voice}</voice><type>quarter</type>${sharp ? '<accidental>sharp</accidental>' : ''}</note>`;
  const part = (id, notes) => `<part id="${id}">${Array.from({ length: 96 }, (_, i) => `<measure number="${i + 1}">
    ${i === 0 ? '<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>' : ''}
    ${i === 70 ? '<attributes><key><fifths>1</fifths></key></attributes>' : ''}
    ${notes(i)}
  </measure>`).join('')}</part>`;
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0"><work><work-title>首调唱名 · 合成谱例</work-title></work>
<part-list><score-part id="P1"><part-name>Soprano</part-name></score-part><score-part id="P2"><part-name>Alto</part-name></score-part></part-list>
${part('P1', i => i === 0
    ? quarter('E') + quarter('F', 1, true) + quarter('G') + quarter('A') + '<backup><duration>4</duration></backup>' + quarter('D', 2).repeat(4)
    : quarter('G').repeat(4))}
${part('P2', i => i === 0
    ? '<note><pitch><step>C</step><octave>4</octave></pitch><duration>3</duration><type>half</type><dot/></note>' + quarter('C')
    : quarter('C').repeat(4))}
</score-partwise>`);
}
