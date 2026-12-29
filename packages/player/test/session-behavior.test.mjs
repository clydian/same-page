import { defaultNotationScale, lyricFontSize, lyricSizeRange } from '../dist/notation-size.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { AlphaTabApiBase, model, NotationElement } from '@coderline/alphatab';
import { playbackAudioSession } from '../dist/playback-audio-session.js';
import { isMusicXmlInstrument } from '../dist/timbre-profile.js';
import { playbackTempo } from '../dist/practice-tempo.js';
import { playbackMeasureVisits } from '../dist/playback-measures.js';
import { createPlaybackMeasureIndex } from '../dist/playback-measure-index.js';
import { CollectionPlaybackError } from '../dist/document-playback.js';
import { PlaybackChannelError } from '../dist/engine.js';
import { MusicXmlError } from '../dist/format.js';
import { ScoreFollowSession, ScoreFollowScroll, playbackMillisecondsUntil, isPointerDrag } from '../dist/score-follow.js';
import { CURRENT_IMPORT_INPUT_VERSION, isCompatibleMusicXmlPreparation } from '../dist/musicxml-direction-timing.js';
// Exercise the shipped session against deterministic engine/Worker adapters.
const compiled = (await readFile(new URL('../dist/session.js', import.meta.url),'utf8')).replace(/^(?:import|export \{).*$/mg,'').replace('export function createPlayerSession','function createPlayerSession').replace(/new URL\([^\n]+import.meta.url\)/,'"prepare.worker.js"');
const factory = new Function('isPartTimbre','createPlaybackApi','assignPlaybackChannels','loadMusicXmlPlaybackScore','alphaTab','applyMusicXmlTimbres','isMusicXmlInstrument','musicXmlPartTimbres','ScoreFollowSession','ScoreFollowScroll','playbackMillisecondsUntil','isPointerDrag','createPlaybackMeasureIndex','playbackMeasureVisits','CollectionPlaybackError','PlaybackChannelError','MusicXmlError','isCompatibleMusicXmlPreparation','playbackAudioSession','defaultNotationScale','lyricFontSize','lyricSizeRange',compiled+'\nreturn createPlayerSession;');

function harness(options = {}) {
 let worker, workerCount = 0, parses = 0, ready, observer;
 const previous = globalThis.Worker, previousParser = globalThis.DOMParser, previousObserver = globalThis.MutationObserver;
 // XML parsing is an external browser adapter in these mixer/follow tests.
 globalThis.DOMParser = class { parseFromString() { parses++; return {documentElement:{children:[]}}; } };
 globalThis.Worker = class { constructor() { worker=this;workerCount++; } terminate() {this.terminated=true;} postMessage(bytes) {this.bytes=bytes;} };
 globalThis.MutationObserver = class { constructor(fn) {observer=this;this.notify=fn;} observe() {} disconnect() {this.disconnected=true;} };
 const event = () => {const listeners=[];return {on(fn){listeners.push(fn);},emit(value){listeners.forEach(fn=>fn(value));}};};
 const api = {settings:{player:{},display:{resources:{elementFonts:new Map([[NotationElement.EffectLyrics,new model.Font('Georgia, serif',16,1)]]),mainGlyphColor:"black",secondaryGlyphColor:"black",staffLineColor:"gray",barSeparatorColor:"black",scoreInfoColor:"black",barNumberColor:"gray"}}},renderer:{partialRenderFinished:event()},isReadyForPlayback:options.playbackReady !== false,score:{tracks:[{},{}]},boundsLookup:{findMasterBar:()=>({staffSystemBounds:{realBounds:{y:100}}})},tickCache:{masterBars:[{masterBar:{index:0},start:0,end:100}]},error:event(),renderStarted:event(),postRenderFinished:event(),playerReady:event(),midiLoaded:event(),soundFontLoaded:event(),soundFontLoad:event(),playerStateChanged:event(),playerPositionChanged:event(),changeTrackVolume(){},changeTrackMute(){},changeTrackSolo(){},renderScore(){ready();},playPause(){},play(){},pause(){},destroy(){},render(){},updateSettings(){},};
 api.partTimbre=()=> 'score';api.partDefaultTimbre=()=>null;api.scoreLoaded=event();
 let playbackScores = [];
 api.renderScores = scores => { playbackScores = scores; api.renderScore(); };
 api.tempoAt = tick => playbackTempo(api.tickCache.masterBars, tick, playbackScores[0]?.tempoMeasures);
 const importScore = prepared => ({
  score: {stylesheet:{},tracks:[{name:'Voice',index:0},{name:'Voice',index:1}]},
  tempoMeasures: prepared.tempoMeasures ?? [],
  measureLabels: prepared.measureLabels,
 });
 const create = factory(value=>['score','piano','aahs','oohs'].includes(value),()=>api,()=>{},importScore,{NotationElement,PlayerMode:{EnabledSynthesizer:1},ScrollMode:{Off:0,OffScreen:2},synth:{PlayerState:{Playing:1}},model:{Color:model.Color,BarNumberDisplay:model.BarNumberDisplay}},()=>{},isMusicXmlInstrument,()=>[],ScoreFollowSession,ScoreFollowScroll,playbackMillisecondsUntil,isPointerDrag,createPlaybackMeasureIndex,playbackMeasureVisits,CollectionPlaybackError,PlaybackChannelError,MusicXmlError,isCompatibleMusicXmlPreparation,()=>playbackAudioSession(options.audioNavigator),defaultNotationScale,lyricFontSize,lyricSizeRange);


 const element={getBoundingClientRect(){return {top:-(options.scrollElement?.scrollTop ?? 0)};},addEventListener(_,fn){ready=fn;},removeEventListener(){},querySelector(){return null;}};
 const session = create(element,new Uint8Array([1]),options);
 if(worker) worker.onmessage({data:{prepared:{bytes:new Uint8Array([1])}}});
 return {session,api,element,worker,observer,get parses(){return parses;},get workerCount(){return workerCount;},dispose(){session.dispose();globalThis.Worker=previous;globalThis.DOMParser=previousParser;globalThis.MutationObserver=previousObserver;}};
}
test('media category is requested only on play and released on pause, error and disposal',()=>{
 const audioSession={type:'auto'};
 const h=harness({audioNavigator:{userAgent:'iPhone',platform:'iPhone',maxTouchPoints:5,audioSession}});
 try {
  assert.equal(audioSession.type,'auto');
  h.api.play=()=>assert.equal(audioSession.type,'playback');
  h.session.playPause(); assert.equal(audioSession.type,'playback');
  h.api.playerStateChanged.emit({state:1}); h.session.playPause();
  h.api.playerStateChanged.emit({state:0}); assert.equal(audioSession.type,'auto');
  h.session.playPause(); assert.equal(audioSession.type,'playback');
  h.api.playerStateChanged.emit({state:0}); assert.equal(audioSession.type,'auto');
  h.api.playerStateChanged.emit({state:1}); assert.equal(audioSession.type,'playback');
  h.api.error.emit(new Error('test')); assert.equal(audioSession.type,'auto');
 } finally {h.dispose();}
 const next=harness({audioNavigator:{userAgent:'iPhone',platform:'iPhone',maxTouchPoints:5,audioSession}});
 try {next.session.playPause();assert.equal(audioSession.type,'playback');}
 finally {next.dispose();}
 assert.equal(audioSession.type,'auto');
});
test('legacy iOS exposes advice after an attempted playback without blocking the synthesizer',()=>{
 const h=harness({audioNavigator:{userAgent:'iPhone OS 16',platform:'iPhone',maxTouchPoints:5}});
 try {
  let plays=0;h.api.play=()=>plays++;
  assert.equal(h.session.getSnapshot().audioHint,undefined);
  h.session.playPause();assert.equal(plays,1);
  assert.match(h.session.getSnapshot().audioHint,/若无声，请关闭静音模式/);
 } finally {h.dispose();}
});
test('focus preserves independent faders and mute/solo while adjusting two volume groups',()=>{
 const h=harness();try {
  const s=h.session; s.mix(1,{volume:.6,muted:true,solo:true});s.focus(0);
  assert.deepEqual(s.getSnapshot().parts.map(p=>[p.volume,p.muted,p.solo]),[[.75,false,false],[.25,true,true]]);
  s.mix(0,{volume:.8});s.focusOther(.15);assert.equal(s.getSnapshot().focus,0);
  assert.equal(s.getSnapshot().parts[1].volume,.15);s.focus(null);
  assert.deepEqual(s.getSnapshot().parts.map(p=>p.volume),[.75,.6]);
  assert.deepEqual(s.getSnapshot().parts.map(p=>p.name),['Voice 1','Voice 2']);
 } finally {h.dispose();}
});
test('prepared input skips Worker and manual browsing suspends follow until restored',async()=>{
 const handlers=new Map();const viewport={scrollTop:0,getBoundingClientRect(){return {top:0};},addEventListener(name,fn){handlers.set(name,fn);},removeEventListener(name){handlers.delete(name);}};
 const h=harness({scrollElement:viewport,prepared:{bytes:new Uint8Array([1])}});try {
  await Promise.resolve();assert.equal(h.workerCount,0);
  handlers.get('wheel')();handlers.get('scroll')();assert.equal(h.session.getSnapshot().following,false);
  h.session.follow();assert.equal(h.session.getSnapshot().following,true);assert.equal(viewport.scrollTop,84);
  handlers.get('keydown')({key:'PageDown'});handlers.get('scroll')();assert.equal(h.session.getSnapshot().following,false);
  h.session.follow();assert.equal(h.session.getSnapshot().following,true);
 } finally {h.dispose();}assert.equal(handlers.size,0);
});


test('public source-session coordinate seek and explicit follow suspension preserve the shipped behavior',async()=>{
 const h=harness({prepared:{bytes:new Uint8Array([1])}});try{
  h.api.tickCache.masterBars[0].end=4000; await Promise.resolve(); const beat={index:3}; h.api.boundsLookup.getBeatAtPos=(x,y)=>{assert.equal(x,12);assert.equal(y,34);return beat;};
  h.api.tickCache.getBeatStart=value=>{assert.equal(value,beat);return 2400;};
  h.session.suspendFollow();h.session.seekAt(12,34);assert.equal(h.api.tickPosition,0);assert.equal(h.session.getSnapshot().following,true);
  h.session.seekAt(NaN,34);assert.equal(h.api.tickPosition,0);
  h.session.suspendFollow();h.api.boundsLookup.getBeatAtPos=()=>null;h.session.seekAt(12,34);assert.equal(h.session.getSnapshot().following,false);
 }finally{h.dispose();}
});

test('current prepared labels, including an empty array, skip the legacy DOM parse',async()=>{
 const h=harness({prepared:{bytes:new Uint8Array([1]),measureLabels:[],importInputVersion:CURRENT_IMPORT_INPUT_VERSION}});
 try {await Promise.resolve();assert.equal(h.workerCount,0);assert.equal(h.parses,0);assert.equal(h.session.getSnapshot().status,'ready');}
 finally {h.dispose();}
 const legacy=harness({prepared:{bytes:new Uint8Array([1])}});
 try {await Promise.resolve();assert.equal(legacy.parses,1);assert.equal(legacy.workerCount,0);}
 finally {legacy.dispose();}
});

test('unknown prepared input is rebuilt from original bytes rather than rendered or surfaced as a playback failure',()=>{
 const replies=[];
 const h=harness({prepared:{bytes:new Uint8Array([99]),importInputVersion:'future-v99'},onPrepared:value=>replies.push(value)});
 try {assert.equal(h.workerCount,1);assert.deepEqual(h.worker.bytes,new Uint8Array([1]));assert.equal(replies.length,1);assert.equal(h.session.getSnapshot().status,'ready');}
 finally {h.dispose();}
});

const musicPartial = {firstMasterBarIndex:0,lastMasterBarIndex:1,renderResult:'<svg><text>whole note</text><rect width="1" height="2"/></svg>'};
const musicalBounds = () => [{bars:[{bars:[{beats:[{}]}]}]}];

test('readable-system signal accepts pathless music after its partial and bounds, while rejecting title SVG alone',async()=>{
 let reports=0;
 const h=harness({prepared:{bytes:new Uint8Array([1]),measureLabels:[]},onFirstReadableSystem:()=>reports++});
 try {
  await Promise.resolve(); h.api.boundsLookup.staffSystems=[]; h.api.postRenderFinished.emit();assert.equal(reports,0);
  h.element.querySelector=()=>({}); h.observer.notify();assert.equal(reports,0,'SVG alone cannot certify notation');
  h.api.boundsLookup.staffSystems=musicalBounds();
  h.api.renderer.partialRenderFinished.emit({firstMasterBarIndex:-1,lastMasterBarIndex:-1,renderResult:'<svg><text>Title</text></svg>'});
  h.api.postRenderFinished.emit();assert.equal(reports,0,'title SVG plus whole-score bounds is not readable music');
  h.api.renderer.partialRenderFinished.emit({...musicPartial,renderResult:null});assert.equal(reports,0,'a layout placeholder is not rendered notation');
  h.api.renderer.partialRenderFinished.emit(musicPartial);assert.equal(reports,1,'whole-note SVG does not require a path');
  h.observer.notify();h.api.postRenderFinished.emit();assert.equal(reports,1);assert.equal(h.observer.disconnected,true);
 } finally {h.dispose();}
 h.observer.notify();h.api.renderer.partialRenderFinished.emit(musicPartial);assert.equal(reports,1);
});

test('musical partial waits for both current bounds and installed SVG in either message order',async()=>{
 for(const boundsFirst of [true,false]) {
  let reports=0;const h=harness({prepared:{bytes:new Uint8Array([1]),measureLabels:[]},onFirstReadableSystem:()=>reports++});
  try {
   await Promise.resolve();h.api.boundsLookup.staffSystems=boundsFirst?musicalBounds():[];
   h.api.renderer.partialRenderFinished.emit(musicPartial);assert.equal(reports,0,'no installed SVG');
   h.element.querySelector=()=>({});h.observer.notify();assert.equal(reports,boundsFirst?1:0);
   if(!boundsFirst){h.api.boundsLookup.staffSystems=musicalBounds();h.api.postRenderFinished.emit();assert.equal(reports,1);}
  }finally{h.dispose();}
 }
});

test('new layout cannot combine an old rendered partial with a title-only SVG',async()=>{
 let reports=0;const h=harness({prepared:{bytes:new Uint8Array([1]),measureLabels:[]},onFirstReadableSystem:()=>reports++});
 try {
  await Promise.resolve();h.api.boundsLookup.staffSystems=[];h.api.renderer.partialRenderFinished.emit(musicPartial);
  h.api.renderStarted.emit();h.element.querySelector=()=>({});h.api.boundsLookup.staffSystems=musicalBounds();
  h.api.postRenderFinished.emit();assert.equal(reports,0);
  h.api.renderer.partialRenderFinished.emit(musicPartial);assert.equal(reports,1);
 }finally{h.dispose();}
});

test('disposal fences late Worker preparation and readiness callbacks',()=>{
 const replies=[];const h=harness({onPrepared:value=>replies.push(value)});h.dispose();
 h.worker.onmessage({data:{prepared:{bytes:new Uint8Array([9])}}});
 assert.equal(replies.length,1);assert.equal(h.worker.terminated,true);
});

test('loading stages use actual engine events once, repeat playback starts, and isolate timing sink exceptions',async()=>{
 const stages=[];
 const h=harness({prepared:{bytes:new Uint8Array([1]),measureLabels:[]},onLoadingStage:stage=>{stages.push(stage);if(stage==='model-ready')throw new Error('failed timing sink');}});
 try {
  await Promise.resolve();assert.deepEqual(stages,['source-prepared','model-ready','ready']);assert.equal(h.session.getSnapshot().status,'ready');
  h.api.midiLoaded.emit();h.api.midiLoaded.emit();h.api.soundFontLoaded.emit();h.api.soundFontLoaded.emit();
  assert.deepEqual(stages.slice(3),['midi-ready','soundfont-ready']);
  h.session.playPause();h.api.playerStateChanged.emit({state:1});h.session.playPause();h.api.playerStateChanged.emit({state:0});h.session.playPause();h.api.playerStateChanged.emit({state:1});
  assert.deepEqual(stages.slice(5),['play-request','playing','play-request','playing']);
  h.api.boundsLookup.staffSystems=musicalBounds();h.element.querySelector=()=>({});h.api.renderer.partialRenderFinished.emit(musicPartial);h.observer.notify();h.api.postRenderFinished.emit();
  assert.equal(stages.filter(stage=>stage==='first-system').length,1);
 } finally {h.dispose();}
 const previous=stages.length;h.api.midiLoaded.emit();h.api.playerStateChanged.emit({state:1});assert.equal(stages.length,previous);
});

test('all seek entry points retain the loop and resolve to the same nearest boundary',async()=>{
 const viewport={scrollTop:0,getBoundingClientRect:()=>({top:0}),addEventListener(){},removeEventListener(){}};
 const h=harness({scrollElement:viewport,prepared:{bytes:new Uint8Array([1])}});
 try {
  h.api.tickCache.masterBars=Array.from({length:8},(_,index)=>({masterBar:{index},start:index*100,end:(index+1)*100}));
  await Promise.resolve();h.session.loop(2,4);
  h.session.seek(7);assert.equal(h.api.tickPosition,400);assert.equal(h.session.getSnapshot().measure,4);
  h.session.seek(0);assert.equal(h.api.tickPosition,200);assert.equal(h.session.getSnapshot().measure,2);
  h.api.boundsLookup.getBeatAtPos=()=>({});h.api.tickCache.getBeatStart=()=>750;
  h.session.seekAt(12,34);assert.equal(h.api.tickPosition,400);
  h.api.tickCache.getBeatStart=()=>350;h.session.seekAt(12,34);assert.equal(h.api.tickPosition,300);
  assert.deepEqual(h.api.playbackRange,{startTick:200,endTick:500});
  h.session.loop(3,3);h.session.seek(7);assert.equal(h.api.tickPosition,300);
  h.session.loop(null);h.session.seek(7);assert.equal(h.api.tickPosition,700);
 }finally{h.dispose();}
});

test('enabling the loop restores the last applied range only within the same session', async () => {
 const prepared = { bytes: new Uint8Array([1]) };
 const visits = Array.from({ length: 8 }, (_, index) => ({ masterBar: { index }, start: index * 100, end: (index + 1) * 100 }));
 const first = harness({ prepared });
 try {
  first.api.tickCache.masterBars = visits;
  await Promise.resolve();
  first.session.loop();
  assert.deepEqual(first.session.getSnapshot().loop, { start: 0, end: 7 });
  first.session.loop(2, 4);
  first.session.previewMeasure(6, { start: 2, end: 6 });
  first.session.previewMeasure(null);
  first.session.loop(null);
  assert.equal(first.session.getSnapshot().loop, null);
  assert.equal(first.api.playbackRange, null);
  first.session.loop(2, 8);
  first.session.loop();
  assert.deepEqual(first.session.getSnapshot().loop, { start: 2, end: 4 });
  assert.deepEqual(first.api.playbackRange, { startTick: 200, endTick: 500 });
 } finally { first.dispose(); }

 const reopened = harness({ prepared });
 try {
  reopened.api.tickCache.masterBars = visits;
  await Promise.resolve();
  assert.equal(reopened.session.getSnapshot().loop, null);
  reopened.session.loop();
  assert.deepEqual(reopened.session.getSnapshot().loop, { start: 0, end: 7 });
 } finally { reopened.dispose(); }
});

test('range preview can leave the loop without seeking and cancel restores browsing and playback',async()=>{
 const viewport={scrollTop:40,getBoundingClientRect:()=>({top:0}),addEventListener(){},removeEventListener(){}};
 const h=harness({scrollElement:viewport,prepared:{bytes:new Uint8Array([1])}});
 try {
  h.api.tickCache.masterBars=Array.from({length:8},(_,index)=>({masterBar:{index},start:index*100,end:(index+1)*100}));
  h.api.score.tracks[0].staves=[{bars:Array.from({length:8},(_,index)=>({voices:[{beats:[{index}]}]}))}];
  const highlights=[];let pauses=0,resumes=0;
  h.api.highlightPlaybackRange=(a,b)=>highlights.push([a.index,b.index]);h.api.clearPlaybackRangeHighlight=()=>{};
  h.api.pause=()=>pauses++;h.api.play=()=>resumes++;
  await Promise.resolve();h.session.loop(2,4);h.session.suspendFollow();viewport.scrollTop=40;
  h.api.playerStateChanged.emit({state:1});
  h.session.previewMeasure(7);assert.equal(pauses,1);assert.equal(h.api.tickPosition,200);
  assert.deepEqual(highlights.at(-1),[2,4]);assert.notEqual(viewport.scrollTop,40);
  h.session.previewMeasure(6);assert.equal(pauses,1);assert.equal(h.api.tickPosition,200);
  h.session.previewMeasure(null);assert.equal(viewport.scrollTop,40);assert.equal(resumes,1);assert.equal(h.session.getSnapshot().following,false);
  assert.deepEqual(h.api.playbackRange,{startTick:200,endTick:500});
  h.api.playerStateChanged.emit({state:0});h.session.previewMeasure(7);h.session.seek(3);assert.equal(h.api.tickPosition,300);assert.equal(h.session.getSnapshot().previewing,false);
  h.api.playerStateChanged.emit({state:1});h.session.previewMeasure(7);h.session.loop(5,7);assert.equal(h.api.tickPosition,500);assert.equal(resumes,2);
  assert.deepEqual(h.api.playbackRange,{startTick:500,endTick:800});
 }finally{h.dispose();}
});

test('score taps resolve the repeated occurrence inside the active loop, starting at the measure boundary',async()=>{
 const h=harness({prepared:{bytes:new Uint8Array([1])}});
 try {
  h.api.tickCache.masterBars=Array.from({length:8},(_,index)=>({masterBar:{index:index%4},start:index*100,end:(index+1)*100}));
  await Promise.resolve();h.session.loop(4,7);
  const beat={voice:{bar:{masterBar:{index:2}}}};
  h.api.boundsLookup.getBeatAtPos=()=>beat;h.api.tickCache.getBeatStart=()=>220;
  h.api.tickCache.getRelativeBeatPlaybackRange=()=>({startTick:20,endTick:80});
  h.session.seekAt(12,34);assert.equal(h.api.tickPosition,600);assert.equal(h.session.getSnapshot().measure,6);
  assert.equal(h.session.getSnapshot().measures[6].sourceIndex,2);
  h.session.seekSource(1);assert.equal(h.api.tickPosition,500);
  h.session.loop(null);h.session.seekAt(12,34);assert.equal(h.api.tickPosition,600,'unrestricted taps retain the closest repeat visit');
  h.session.seek(4);h.session.seekAt(12,34);assert.equal(h.api.tickPosition,200,'equal distances prefer the earlier repeat visit');
  h.session.loop(3,5);h.session.seek(5);h.session.seekAt(12,34);
  assert.equal(h.api.tickPosition,500,'a repeat outside the loop still clamps to the nearest loop boundary');
 }finally{h.dispose();}
});

test('position and seek agree at a tick shared by successive playback visits',async()=>{
 const h=harness({prepared:{bytes:new Uint8Array([1])}});
 try {
  h.api.tickCache.masterBars=[
   {masterBar:{index:0},start:0,end:100},
   {masterBar:{index:1},start:100,end:100},
   {masterBar:{index:2},start:100,end:200},
  ];
  await Promise.resolve();
  h.api.playerPositionChanged.emit({currentTick:100});
  assert.equal(h.session.getSnapshot().measure,2);
  h.api.playerPositionChanged.emit({currentTick:99});
  assert.equal(h.session.getSnapshot().measure,0);
  h.session.seek(1);
  assert.equal(h.api.tickPosition,100);
  assert.equal(h.session.getSnapshot().measure,2);
 }finally{h.dispose();}
});

test('preview marker refreshes after reflow even when a manual browsing anchor wins',async()=>{
 const previousDocument=globalThis.document,markers=[];
 globalThis.document={createElement:()=>({style:{},setAttribute(){},remove(){}})};
 const viewport={scrollTop:0,clientHeight:600,getBoundingClientRect:()=>({top:0}),addEventListener(){},removeEventListener(){}};
 const h=harness({scrollElement:viewport,prepared:{bytes:new Uint8Array([1])}});
 try {
  await Promise.resolve();h.element.append=marker=>markers.push(marker);
  let width=100;const bounds=()=>({realBounds:{x:10,y:400,w:width,h:80},staffSystemBounds:{realBounds:{y:100}}});
  h.api.boundsLookup.findMasterBar=bounds;h.api.boundsLookup.findMasterBarByIndex=bounds;
  h.api.boundsLookup.staffSystems=[{realBounds:{y:100,h:100},bars:[{index:0}]}];
  h.session.suspendFollow();h.api.renderStarted.emit();h.session.previewMeasure(0);assert.equal(markers.at(-1).style.width,'100px');assert.equal(viewport.scrollTop,292,'preview scrolls to actual measure bounds rather than stale system bounds');
  width=150;h.api.postRenderFinished.emit();assert.equal(markers.at(-1).style.width,'150px');assert.equal(viewport.scrollTop,292,'pending browse anchors cannot override endpoint preview');
 }finally{h.dispose();globalThis.document=previousDocument;}
});


test('rhythm controls and seek-only count-in preserve ordinary pause/resume and the latest destination', async () => {
 const h=harness({prepared:{bytes:new Uint8Array([1])}});
 try {
  h.api.tickCache.masterBars=Array.from({length:4},(_,index)=>({masterBar:{index,timeSignatureNumerator:index===2?3:4},start:index*100,end:(index+1)*100,tempoChanges:[{tick:index*100,tempo:80+index*10}]}));
  await Promise.resolve(); const starts=[];
  h.api.play=()=>{starts.push({tick:h.api.tickPosition,volume:h.api.countInVolume});h.api.playerStateChanged.emit({state:1});};
  h.api.pause=()=>h.api.playerStateChanged.emit({state:0});
  h.session.rhythm({countIn:true,volume:.4});h.session.playPause();assert.equal(starts.at(-1).volume,0,'first start is immediate');
  h.session.pause();h.session.seek(2);assert.equal(h.session.getSnapshot().playing,false);h.session.playPause();assert.deepEqual(starts.at(-1),{tick:200,volume:.4});
  assert.equal(h.session.getSnapshot().countInBeats,3);
  // Worker seek replies can arrive after the host has requested count-in.
  h.api.playerPositionChanged.emit({currentTick:200});assert.equal(h.api.countInVolume,.4);
  h.api.playerPositionChanged.emit({currentTick:100,countInId:0});assert.equal(h.session.getSnapshot().measure,2,'late main replies cannot move the new target');
  h.api.playerPositionChanged.emit({currentTick:0,countInId:1,countInBeat:2,countInBeats:3});assert.equal(h.session.getSnapshot().measure,2);assert.equal(h.session.getSnapshot().countInBeat,2);
  h.session.seek(3);assert.equal(starts.at(-1).tick,300);assert.equal(h.session.getSnapshot().countInBeats,4);
  h.session.pause();assert.equal(h.session.getSnapshot().countInBeats,0);h.session.playPause();assert.equal(starts.at(-1).volume,0,'cancelled count-in does not reappear on ordinary resume');
  h.session.rhythm({metronome:true,volume:.23});assert.equal(h.api.metronomeVolume,.23);
  h.session.rhythm({metronome:false});assert.equal(h.api.metronomeVolume,0);
  h.session.speed(.834);assert.equal(h.api.playbackSpeed,.83);h.session.speed(9);assert.equal(h.api.playbackSpeed,2);
  h.session.speed(NaN);assert.equal(h.api.playbackSpeed,2);
 } finally {h.dispose();}
});
test('completed count-in clears progress at main audio entry, while ordinary looping does not arm another', async () => {
 const h=harness();try {
  h.api.play=()=>{};h.session.rhythm({countIn:true});h.session.seek(0);h.session.playPause();
  h.api.playerPositionChanged.emit({currentTick:1,countInId:1,countInBeat:1,countInBeats:4});
  h.api.playerPositionChanged.emit({currentTick:0,countInId:1,countInFinished:true});assert.equal(h.session.getSnapshot().countInBeats,0);assert.equal(h.api.countInVolume,0);
  h.api.playerPositionChanged.emit({currentTick:0});assert.equal(h.api.countInVolume,0);
 }finally{h.dispose();}
});

test('a seek immediately after pause does not resume while the Worker still reports playing', () => {
 const h=harness();try {
  let starts=0;h.api.play=()=>starts++;
  h.api.playerStateChanged.emit({state:1});h.session.pause();h.session.seek(0);
  assert.equal(starts,0);h.session.playPause();assert.equal(starts,0,'resume waits for the pending pause');h.api.playerStateChanged.emit({state:0});assert.equal(starts,1);
 }finally{h.dispose();}
});

// Preserve the native asynchronous pause callback, including its cursor rewind.
function asyncTransport(h) {
 const commands=[];let playing=false,tick=0,starts=[];
 Object.defineProperty(h.api,'tickPosition',{get:()=>tick,set:value=>commands.push(()=>{tick=value;h.api.playerPositionChanged.emit({currentTick:tick,isSeek:true});})});
 const native={_isDestroyed:false,_currentBeat:{beat:{}},_tickCache:{getBeatStart:()=>0},_player:h.api,scrollToCursor(){},uiFacade:{triggerEvent(){}},container:{}};
 h.api.play=()=>commands.push(()=>{if(playing)return;playing=true;starts.push({tick,volume:h.api.countInVolume});h.api.playerStateChanged.emit({state:1});});
 h.api.pause=()=>commands.push(()=>{if(!playing)return;playing=false;AlphaTabApiBase.prototype._onPlayerStateChanged.call(native,{stopped:false,state:0});h.api.playerStateChanged.emit({state:0});});
 return {drain(){let limit=100;while(commands.length){assert.ok(limit--,'transport must settle');commands.shift()();}},get tick(){return tick;},get playing(){return playing;},starts};
}
test('playing score taps survive the native asynchronous pause rewind with or without count-in',async()=>{
 for(const countIn of [false,true]) {
  const h=harness({prepared:{bytes:new Uint8Array([1])}});
  try {
   h.api.tickCache.masterBars=Array.from({length:4},(_,index)=>({masterBar:{index,timeSignatureNumerator:index===2?3:4},start:index*100,end:(index+1)*100}));
   await Promise.resolve();const transport=asyncTransport(h);
   h.api.boundsLookup.getBeatAtPos=()=>({voice:{bar:{masterBar:{index:2}}}});
   h.session.rhythm({countIn});h.session.playPause();transport.drain();
   h.session.seekAt(12,34);transport.drain();
   assert.equal(transport.tick,200,'the native pause reply must not restore the old beat');
   assert.equal(h.session.getSnapshot().measure,2);assert.equal(transport.playing,true);
   assert.deepEqual(transport.starts.at(-1),{tick:200,volume:countIn?.5:0});
   if(countIn){h.api.playerPositionChanged.emit({currentTick:220,countInId:1,countInFinished:true});assert.equal(h.session.getSnapshot().measure,2);assert.equal(h.session.getSnapshot().countInBeats,0);h.api.playerPositionChanged.emit({currentTick:310});assert.equal(h.session.getSnapshot().measure,3,'position updates continue after buffered count-in completion');}
  } finally {h.dispose();}
 }
});

test('pending seeks retain only the last destination and respect pause, resume and disposal',async()=>{
 for(const action of ['continue','pause','resume','dispose']) {
  const h=harness({prepared:{bytes:new Uint8Array([1])}});
  try {
   h.api.tickCache.masterBars=Array.from({length:4},(_,index)=>({masterBar:{index},start:index*100,end:(index+1)*100}));
   await Promise.resolve();const transport=asyncTransport(h);
   h.session.rhythm({countIn:true});h.session.playPause();transport.drain();
   h.session.seek(1);h.session.seek(3);
   h.api.playerPositionChanged.emit({currentTick:0});assert.equal(h.session.getSnapshot().measure,3);
   if(action==='pause'||action==='resume')h.session.pause();
   if(action==='resume')h.session.playPause();
   if(action==='dispose')h.session.dispose();
   transport.drain();
   assert.equal(transport.tick,action==='dispose'?0:300);
   assert.equal(transport.playing,action==='continue'||action==='resume');
   assert.equal(transport.starts.length,action==='continue'||action==='resume'?2:1);
   if(action==='resume')assert.equal(transport.starts.at(-1).volume,0,'ordinary resume after a cancelled seek does not add count-in');
  } finally {h.dispose();}
 }
});

// Drive the shipped native cursor handler and its deferred animation frame.
function cursorFrame(h) {
 const frames=[],transitions=[];
 const bounds={onNotesX:100,realBounds:{x:100,w:50},barBounds:{masterBarBounds:{index:3,visualBounds:{x:80,y:20,w:200,h:100}}}};
 const native={settings:{player:{enableAnimatedBeatCursor:true,enableElementHighlighting:false,scrollMode:0}},_player:{state:1},
  _beatCursor:{transitionToX(duration,x){transitions.push({duration,x});},setBounds(){}},_barCursor:{setBounds(){}},
  _previousTick:300,_currentBeatBounds:null,
  get customCursorHandler(){return h.api.customCursorHandler;},
  uiFacade:{beginInvoke(fn){frames.push(fn);},removeHighlights(){}},_onPlayedBeatChanged(){},_onActiveBeatsChanged(){}
 };
 AlphaTabApiBase.prototype._updateCursorHandler.call(native);
 AlphaTabApiBase.prototype._internalCursorUpdateBeat.call(native,{beat:{voice:{bar:{index:3}}},duration:600,start:300,tickDuration:100,beatLookup:{highlightedBeats:[]},cursorMode:0},false,{},bounds,false,1,true);
 return {transitions,flush(){while(frames.length)frames.shift()();}};
}
test('count-in holds the real native cursor at the target until main audio and fences late animation frames',async()=>{
 const h=harness({prepared:{bytes:new Uint8Array([1])}});
 try {
  h.api.tickCache.masterBars=Array.from({length:4},(_,index)=>({masterBar:{index},start:index*100,end:(index+1)*100}));
  await Promise.resolve();h.session.rhythm({countIn:true});h.session.seek(3);h.session.playPause();
  const counting=cursorFrame(h);counting.flush();
  assert.ok(counting.transitions.length>0);
  assert.ok(counting.transitions.every(item=>item.duration===0&&item.x===100),'preparatory beats cannot start the native forward animation');
  const late=cursorFrame(h);const before=late.transitions.length;
  h.api.playerPositionChanged.emit({currentTick:320,countInId:1,countInFinished:true});
  late.flush();assert.equal(late.transitions.length,before,'a queued count-in frame cannot freeze resumed music');
  const main=cursorFrame(h);main.flush();assert.ok(main.transitions.some(item=>item.duration>0),'ordinary playback restores the native smooth cursor');
  h.session.seek(2); // A new count-in owns a different cursor generation.
  h.api.playerStateChanged.emit({state:0});
  const cancelled=cursorFrame(h);const placed=cancelled.transitions.length;
  h.session.pause();cancelled.flush();assert.equal(cancelled.transitions.length,placed,'cancelled count-in cannot replay a queued cursor transition');
 } finally {h.dispose();}
});

test('draft range preview merges whole bars per row, deduplicates repeat visits, and survives reflow',async()=>{
 const previousDocument=globalThis.document,markers=[];
 globalThis.document={createElement:()=>({style:{},setAttribute(){},remove(){this.removed=true;}})};
 const viewport={scrollTop:40,clientHeight:600,getBoundingClientRect:()=>({top:0}),addEventListener(){},removeEventListener(){}};
 const h=harness({scrollElement:viewport,prepared:{bytes:new Uint8Array([1])}});
 try {
  h.element.append=marker=>markers.push(marker);
  h.api.tickCache.masterBars=[0,1,0,1,2,3].map((index,visit)=>({masterBar:{index},start:visit*100,end:(visit+1)*100}));
  let width=100,paused=0,resumed=0,cleared=0;
  h.api.boundsLookup.findMasterBar=master=>({realBounds:{x:10+(master.index%2)*width,y:100+Math.floor(master.index/2)*200,w:width,h:80}});
  h.api.pause=()=>paused++;h.api.play=()=>resumed++;h.api.clearPlaybackRangeHighlight=()=>cleared++;
  await Promise.resolve();h.session.loop(0,1);h.session.suspendFollow();viewport.scrollTop=40;h.api.playerStateChanged.emit({state:1});
  h.session.previewMeasure(4,{start:1,end:4});
  const visible=()=>markers.filter(marker=>!marker.removed);
  assert.deepEqual(visible().map(marker=>[marker.style.left,marker.style.top,marker.style.width,marker.style.height]),[['10px','100px','200px','80px'],['10px','300px','100px','80px']]);
  assert.equal(paused,1);assert.ok(cleared>0);assert.equal(h.api.tickPosition,0);assert.deepEqual(h.api.playbackRange,{startTick:0,endTick:200});
  assert.equal(viewport.scrollTop,192,'scrolling follows the active endpoint while the whole range stays highlighted');
  h.session.previewMeasure(3,{start:3,end:3});assert.equal(visible().length,1);assert.equal(visible()[0].style.width,'100px');
  width=150;h.api.postRenderFinished.emit();assert.equal(visible().length,1);assert.equal(visible()[0].style.left,'160px');assert.equal(visible()[0].style.width,'150px');
  h.session.previewMeasure(null);assert.equal(visible().length,0);assert.equal(viewport.scrollTop,40);assert.equal(resumed,1);assert.deepEqual(h.session.getSnapshot().loop,{start:0,end:1});
 }finally{h.dispose();globalThis.document=previousDocument;}
});


test('a slow but live playback preparation can finish after the old one-minute deadline', async t => {
 t.mock.timers.enable({apis:['setTimeout']});
 const h=harness({playbackReady:false,prepared:{bytes:new Uint8Array([1]),measureLabels:[]}});
 try {
  await Promise.resolve();t.mock.timers.tick(61000);
  assert.equal(h.session.getSnapshot().status,'preparing');
  h.api.isReadyForPlayback=true;h.api.playerReady.emit();
  assert.equal(h.session.getSnapshot().status,'ready');
 } finally {h.dispose();}
});

test('preparation reports actual download progress and independently completed engine work', async () => {
 const h=harness({playbackReady:false,prepared:{bytes:new Uint8Array([1]),measureLabels:[]}});
 try {
  await Promise.resolve();assert.equal(h.session.getSnapshot().message,'正在加载音色…');
  h.api.soundFontLoad.emit({loaded:20,total:100});assert.deepEqual(h.session.getSnapshot().loadingProgress,{loaded:20,total:100});
  h.api.soundFontLoaded.emit();assert.equal(h.session.getSnapshot().message,'正在生成播放数据…');
  assert.equal(h.session.getSnapshot().loadingProgress,undefined);
  h.api.midiLoaded.emit();assert.equal(h.session.getSnapshot().message,'正在完成谱面排版…');
  h.api.isReadyForPlayback=true;h.api.playerReady.emit();assert.equal(h.session.getSnapshot().status,'ready');
 } finally {h.dispose();}
});
test('a stalled attempt still ends at the extended deadline and ignores late readiness', async t => {
 t.mock.timers.enable({apis:['setTimeout']});
 const h=harness({playbackReady:false,prepared:{bytes:new Uint8Array([1]),measureLabels:[]}});
 try {
  await Promise.resolve();t.mock.timers.tick(180000);assert.equal(h.session.getSnapshot().status,'error');
  h.api.isReadyForPlayback=true;h.api.playerReady.emit();assert.equal(h.session.getSnapshot().status,'error');
 } finally {h.dispose();}
});


test('notation theme changes render resources without resetting practice state or reparsing source', () => {
 const h=harness();try {
  h.session.speed(.8); h.session.mix(0,{muted:true}); h.session.solfege(false);
  const before=h.session.getSnapshot(), colors={...h.api.settings.display.resources};
  let renders=0;h.api.render=()=>renders++;
  h.session.notationTheme('inverted');
  assert.equal(h.api.settings.display.resources.mainGlyphColor.r,230);
  assert.strictEqual(h.session.getSnapshot(),before);
  assert.equal(renders,1);
  h.session.notationTheme('inverted');assert.equal(renders,1);
  h.session.notationTheme('original');
  assert.deepEqual(h.api.settings.display.resources,colors);
  assert.strictEqual(h.session.getSnapshot(),before);
  assert.equal(h.workerCount,1);
  h.session.dispose();h.session.notationTheme('inverted');assert.equal(renders,2);
 }finally{h.dispose();}
});

for (const collection of [false, true]) test(`following positions once per system and handles discontinuous entries (collection=${collection})`,async()=>{
 const viewport={scrollTop:0,clientHeight:600,getBoundingClientRect:()=>({top:0,bottom:600}),addEventListener(){},removeEventListener(){}};
 const h=harness({scrollElement:viewport,prepared:{bytes:new Uint8Array([1])}});
 try {
  h.api.isCollection=collection;h.api.sourceIndex=bar=>bar.index;h.api.playbackVisits=playbackMeasureVisits(['1','2','3','4','5','6']);h.api.tempoAt=()=>({bpm:80,unit:'quarter'});
  const rows=[100,420,740].map(y=>({realBounds:{x:0,y,w:300,h:280}}));
  h.api.tickCache.masterBars=Array.from({length:6},(_,index)=>({masterBar:{index},start:index*100,end:(index+1)*100}));
  h.api.boundsLookup.staffSystems=rows;
  h.api.boundsLookup.findMasterBar=bar=>({realBounds:{...rows[Math.floor(bar.index/2)].realBounds,y:rows[Math.floor(bar.index/2)].realBounds.y+25},staffSystemBounds:rows[Math.floor(bar.index/2)]});
  await Promise.resolve();h.api.playerStateChanged.emit({state:1});
  h.api.playerPositionChanged.emit({currentTick:1});assert.equal(viewport.scrollTop,0,'first system is already in a reasonable reading position');
  h.api.playerPositionChanged.emit({currentTick:100});assert.equal(viewport.scrollTop,0,'same-system measure does not change the reading position');
  h.api.playerPositionChanged.emit({currentTick:200});assert.equal(viewport.scrollTop,404,'entry aligns the whole system rather than the measure bounds');
  h.api.playerPositionChanged.emit({currentTick:300});assert.equal(viewport.scrollTop,404,'second measure leaves the system fixed');
  h.api.playerPositionChanged.emit({currentTick:400});assert.equal(viewport.scrollTop,724);
  h.api.playerPositionChanged.emit({currentTick:0});assert.equal(viewport.scrollTop,84,'repeat back to an earlier system repositions');
  h.session.suspendFollow();viewport.scrollTop=0;h.api.playerPositionChanged.emit({currentTick:200});assert.equal(viewport.scrollTop,0,'manual browsing remains untouched');
 }finally{h.dispose();}
});

for (const layoutFirst of [false,true]) test(`paused first system is visible before playback (layoutFirst=${layoutFirst})`,()=>{
 const viewport={scrollTop:0,clientHeight:390,getBoundingClientRect:()=>({top:0,bottom:390}),addEventListener(){},removeEventListener(){}};
 const h=harness({scrollElement:viewport,playbackReady:false});
 try {
  const row={realBounds:{x:0,y:154,w:370,h:309}};
  h.api.boundsLookup.findMasterBar=()=>({staffSystemBounds:row});
  h.api.renderStarted.emit();
  if(layoutFirst) h.api.postRenderFinished.emit();
  h.api.isReadyForPlayback=true;h.api.playerReady.emit();
  if(!layoutFirst) h.api.postRenderFinished.emit();
  assert.equal(viewport.scrollTop,138);
  viewport.scrollTop=0;row.realBounds.h=200;
  h.api.renderStarted.emit();h.api.postRenderFinished.emit();
  assert.equal(viewport.scrollTop,0,'retain the title when the first system fits');
 }finally{h.dispose();}
});

test('first position retries missing system bounds without waiting for another measure',async()=>{
 const viewport={scrollTop:0,clientHeight:600,getBoundingClientRect:()=>({top:0,bottom:600}),addEventListener(){},removeEventListener(){}};
 const h=harness({scrollElement:viewport,prepared:{bytes:new Uint8Array([1])}});
 try {
  const row={realBounds:{x:0,y:500,w:300,h:180}};
  h.api.boundsLookup.findMasterBar=()=>undefined;
  await Promise.resolve();
  h.api.playerPositionChanged.emit({currentTick:1});assert.equal(viewport.scrollTop,0);
  h.api.boundsLookup.findMasterBar=()=>({staffSystemBounds:{...row,realBounds:{...row.realBounds,h:NaN}}});
  h.api.playerPositionChanged.emit({currentTick:2});assert.equal(viewport.scrollTop,0);
  h.api.boundsLookup.findMasterBar=()=>({staffSystemBounds:row});
  h.api.playerPositionChanged.emit({currentTick:3});assert.equal(viewport.scrollTop,484);
  h.api.playerPositionChanged.emit({currentTick:4});assert.equal(viewport.scrollTop,484);
 } finally {h.dispose();}
});

test('MusicXML reflows at hundredth precision without changing the lyric preference',()=>{
 const h=harness();
 try {
  assert.equal(h.session.getSnapshot().notationScale,.8);
  h.session.lyricSize(18);
  for(const scale of [.32,.88,1.2,.8]) {
   h.session.notationScale(scale);
   assert.equal(h.session.getSnapshot().notationScale,scale);
   assert.equal(h.api.settings.display.scale,scale);
   assert.equal(h.api.settings.display.resources.elementFonts.get(NotationElement.EffectLyrics).size,13.5);
  }
 }finally{h.dispose();}
});

test('lyric sizes relayout the native font without changing transport or mix',()=>{
 const h=harness();
 try {
  h.session.seek(0); h.session.loop(0,0); h.session.mix(0,{volume:.6,muted:true});
  const before=h.session.getSnapshot();
  for(const size of [12,16.5,18,24,16]) {
   h.session.lyricSize(size);
   assert.equal(h.api.settings.display.resources.elementFonts.get(NotationElement.EffectLyrics).size,size * .75);
   assert.deepEqual(h.session.getSnapshot(),before);
  }
  h.session.lyricSize(99);
  assert.equal(h.api.settings.display.resources.elementFonts.get(NotationElement.EffectLyrics).size,12);
 }finally{h.dispose();}
});

for(const collection of [false,true]) test(`following only moves in the final playback window and completes at the new system (collection=${collection})`,async()=>{
 let now=0,id=0;const frames=new Map(),handlers=new Map();
 const view={performance:{now:()=>now},document:{hidden:false},matchMedia:()=>({matches:false}),getComputedStyle:()=>({scrollPaddingTop:'16px'}),requestAnimationFrame(fn){frames.set(++id,fn);return id;},cancelAnimationFrame(key){frames.delete(key);}};
 const viewport={scrollTop:0,scrollHeight:2000,clientHeight:600,ownerDocument:{defaultView:view,addEventListener(){},removeEventListener(){}},getBoundingClientRect:()=>({top:0,bottom:600}),addEventListener(n,fn){handlers.set(n,fn);},removeEventListener(){}};
 const h=harness({scrollElement:viewport,prepared:{bytes:new Uint8Array([1])}});
 try{
  const rows=[100,500].map((y,index)=>({bars:[{index}],realBounds:{x:0,y,w:300,h:180}}));
  h.api.isCollection=collection;h.api.sourceIndex=bar=>bar.index;h.api.playbackVisits=playbackMeasureVisits(['1','2']);h.api.tempoAt=()=>({bpm:120,unit:1});
  h.api.tickCache.masterBars=rows.map((_,index)=>({masterBar:{index},start:index*3840,end:(index+1)*3840,tempoChanges:[{tick:index*3840,tempo:120}]}));
  h.api.boundsLookup.staffSystems=rows;h.api.boundsLookup.findMasterBar=bar=>({realBounds:rows[bar.index].realBounds,staffSystemBounds:collection?{...rows[bar.index],bars:[{index:bar.index}]}:rows[bar.index]});
  await Promise.resolve();h.api.playerStateChanged.emit({state:1});
  h.api.playerPositionChanged.emit({currentTick:100});h.api.playerPositionChanged.emit({currentTick:3600});assert.equal(viewport.scrollTop,0);assert.equal(frames.size,0,'125ms before entry remains still');
  now=100;h.api.playerPositionChanged.emit({currentTick:3610});assert.equal(frames.size,1);
  now=160;const pending=[...frames.values()];frames.clear();pending.forEach(fn=>fn());assert.ok(viewport.scrollTop>0&&viewport.scrollTop<484);
  now=200;h.api.playerPositionChanged.emit({currentTick:3800});assert.equal(viewport.scrollTop,484);assert.equal(frames.size,0,'fresh clock reply settles before entry even without another rAF');
  now=220;h.api.playerPositionChanged.emit({currentTick:3840});assert.equal(viewport.scrollTop,484);assert.equal(frames.size,0,'entry cannot retain an animation tail');
  h.api.playerPositionChanged.emit({currentTick:3841});assert.equal(viewport.scrollTop,484);
  h.session.seek(0);h.api.playerStateChanged.emit({state:0});h.api.playerStateChanged.emit({state:1});h.api.playerPositionChanged.emit({currentTick:0,isSeek:true});viewport.scrollTop=0;
  now=300;h.api.playerPositionChanged.emit({currentTick:3610});assert.equal(frames.size,1);
  handlers.get('wheel')();assert.equal(frames.size,0);h.api.playerPositionChanged.emit({currentTick:3611});assert.equal(frames.size,0,'pending user input cannot restart the cancelled transition');
  h.session.follow();viewport.scrollTop=0;h.api.renderStarted.emit();h.api.playerPositionChanged.emit({currentTick:3612});assert.equal(viewport.scrollTop,0);assert.equal(frames.size,0,'pending reflow cannot consume old bounds');
  h.api.postRenderFinished.emit();h.api.playerPositionChanged.emit({currentTick:3613});assert.equal(frames.size,1,'current bounds restore follow after reflow');
 }finally{h.dispose();}
});
