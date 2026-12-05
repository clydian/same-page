import assert from 'node:assert/strict';
import test from 'node:test';
import * as at from '@coderline/alphatab';
import {loadMusicXml,loadPreparedMusicXml} from '@same-page/player/engine';
import {prepareMusicXmlForAlphaTabBytes} from '@same-page/player/musicxml-direction-timing';
import {restoreSourceTextDeclarations} from '../src/source-text-declarations.ts';
import {restoreSourceWedgeDeclarations} from '../src/source-wedge-declarations.ts';
const notes=v=>Array.from({length:4},()=>`<note><pitch><step>C</step><octave>5</octave></pitch><duration>2</duration><voice>${v}</voice><type>quarter</type></note>`).join('');
const source=(directions,voices=1)=>new TextEncoder().encode(`<score-partwise version="4.0"><part-list><score-part id="P"><part-name>Voice</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>${directions}${Array.from({length:voices},(_,i)=>(i?'<backup><duration>8</duration></backup>':'')+notes(i+1)).join('')}</measure></part></score-partwise>`);
const words='<direction placement="above"><direction-type><words font-style="italic">First</words><words font-weight="bold">Second</words></direction-type><offset>1</offset></direction>';
const wedge=placement=>`<direction placement="${placement}"><direction-type><wedge type="crescendo" number="1"/></direction-type><offset>1</offset></direction><direction placement="${placement}"><direction-type><wedge type="stop" number="1"/></direction-type><offset>7</offset></direction>`;
const load=bytes=>loadMusicXml(bytes,new at.Settings());
function render(score, hideText = false) {
  const settings = new at.Settings();
  settings.core.engine = 'svg';
  settings.core.enableLazyLoading = false;
  settings.display.staveProfile = at.StaveProfile.Score;
  if (hideText) settings.notation.elements.set(at.NotationElement.EffectText, false);
  const renderer = new at.rendering.ScoreRenderer(settings), pieces = [];
  renderer.width = 900;
  renderer.error.on(error => { throw error; });
  renderer.partialRenderFinished.on(event => {
    if (typeof event.renderResult === 'string') pieces.push(event.renderResult);
  });
  try { renderer.renderScore(score, [0]); return pieces.join(''); } finally { renderer.destroy(); }
}
const bar=score=>score.tracks[0].staves[0].bars[0];
test('all source words retain authored order, exact offbeat, placement and independent style',()=>{const p=prepareMusicXmlForAlphaTabBytes(source(words));assert.deepEqual(p.wordEventsByPart[0],[{measureIndex:0,quarter:.5,staff:null,text:'First',placement:'above',italic:true},{measureIndex:0,quarter:.5,staff:null,text:'Second',placement:'above',bold:true}]);const b=bar(load(source(words)));assert.deepEqual(b.sourceTexts.map(t=>[t.displayStart,t.text]),[[480,'First'],[480,'Second']]);const score=load(source(words));assert.match(render(score),/First/);assert.match(render(score),/Second/);assert.doesNotMatch(render(score,true),/First|Second/);});
test('unsupported named fonts retain the whole part on the legacy words path', () => {
  const xml = source('<direction><direction-type><words font-family="custom">LEGACY</words></direction-type></direction>');
  const score = load(xml);
  assert.equal(prepareMusicXmlForAlphaTabBytes(xml).wordEventsByPart[0], null);
  assert.equal(bar(score).sourceTexts, null);
  assert.match(render(score), /LEGACY/);
});
test('source words stage atomically and do not replace valid declarations on an invalid event',()=>{const score=load(source(words)),track=score.tracks[0],before=bar(score).sourceTexts;assert.equal(restoreSourceTextDeclarations(track,[{measureIndex:0,quarter:.5,staff:null,text:'valid'},{measureIndex:99,quarter:0,staff:null,text:'invalid'}]),false);assert.equal(bar(score).sourceTexts,before);});
for(const placement of ['above','below'])test(`source offbeat ${placement} wedge has one independent display interval across three voices`,()=>{const b=bar(load(source(wedge(placement),3)));assert.deepEqual(b.sourceWedges.map(w=>[w.displayStart,w.displayEnd,w.placement]),[[480,3360,placement==='above'?at.model.SourceWedgePlacement.Above:at.model.SourceWedgePlacement.Below]]);
  assert.deepEqual(b.voices[0].beats.map(beat => [beat.playbackStart, beat.playbackDuration]), [[0,960],[960,960],[1920,960],[2880,960]]);
});
test('native SVG honors authored sides for simultaneous words and wedges', () => {
  const directions = '<direction placement="above"><direction-type><words>TOP</words></direction-type></direction>'
    + '<direction placement="below"><direction-type><words>BOTTOM</words></direction-type></direction>';
  const svg = render(load(source(directions + wedge('above'))));
  const y = text => Number(svg.match(new RegExp(`y="([^" ]+)"[^>]*>${text}</text>`))?.[1]);
  assert.ok(y('TOP') < y('BOTTOM'));
  assert.notEqual(svg, render(load(source(directions + wedge('below')))));
});
test('invalid incomplete source wedges preserve existing per-part declarations',()=>{const score=load(source(wedge('above'))),track=score.tracks[0],before=bar(score).sourceWedges;assert.equal(restoreSourceWedgeDeclarations(track,[{type:'crescendo',number:'2',measureIndex:0,quarter:0,staff:null,voice:null}]),false);assert.equal(bar(score).sourceWedges,before);});
test('cloned preparation and public Worker JSON retain words and wedges, with legacy fallback',()=>{
  const prepared = structuredClone(prepareMusicXmlForAlphaTabBytes(source(words+wedge('above'),3)));
  const score = loadPreparedMusicXml(prepared, new at.Settings());
  const legacy = loadPreparedMusicXml({ ...prepared, wordEventsByPart: undefined, wedgeEventsByPart: undefined }, new at.Settings());
  assert.equal(bar(legacy).sourceTexts, null);
  assert.equal(bar(legacy).sourceWedges, null);
const clone=at.model.JsonConverter.jsObjectToScore(at.model.JsonConverter.scoreToJsObject(score));assert.deepEqual(bar(clone).sourceTexts.map(t=>[t.text,t.displayStart,t.placement]),bar(score).sourceTexts.map(t=>[t.text,t.displayStart,t.placement]));assert.deepEqual(bar(clone).sourceWedges.map(w=>[w.sourceId,w.displayStart,w.displayEnd,w.placement]),bar(score).sourceWedges.map(w=>[w.sourceId,w.displayStart,w.displayEnd,w.placement]));});
