import { readMusicXmlDocument, readSingleMusicXmlSource } from './format.ts';
import { prepareMusicXmlDirectionTiming } from './musicxml-direction-timing.ts';
import { CURRENT_IMPORT_INPUT_VERSION, isCompatibleMusicXmlPreparation } from './preparation-format.ts';
import type { PreparedMusicXml, PreparedMusicXmlDocument } from './musicxml-direction-timing.ts';
import { parseOrderedMusicXml, writeOrderedMusicXml } from './musicxml-ordered.ts';
import { hasMusicXmlTieMarkers, normalizeMusicXmlTies, normalizeMusicXmlTransposedTies } from './musicxml-transposed-ties.ts';
import { mirrorMusicXmlRepeatEndings, normalizeMusicXmlRepeatEndings } from './musicxml-repeat-endings.ts';

export class IncompatibleMusicXmlPreparationError extends Error {
  readonly code = 'INCOMPATIBLE_MUSICXML_PREPARATION';
  constructor() {
    super('乐谱准备版本不兼容，请从原始文件重新准备。');
    this.name = 'IncompatibleMusicXmlPreparationError';
  }
}

function normalizeLegacyMusicXml(bytes: Uint8Array): Uint8Array {
  return normalizeMusicXmlRepeatEndings(normalizeMusicXmlTransposedTies(bytes));
}

/** Complete disposable import input. Keep source metadata from before normalization. */
function prepareScore(xml: string): PreparedMusicXml {
  const tree = parseOrderedMusicXml(xml);
  const metadata = prepareMusicXmlDirectionTiming(tree);
  let bytes: Uint8Array;
  if (xml.includes('<![CDATA[')) {
    // The parser emits CDATA as text. The old byte passes can trim it on reparse.
    bytes = normalizeLegacyMusicXml(writeOrderedMusicXml(tree));
  } else {
    if (hasMusicXmlTieMarkers(xml)) normalizeMusicXmlTies(tree);
    mirrorMusicXmlRepeatEndings(tree);
    bytes = writeOrderedMusicXml(tree);
  }
  return {
    bytes,
    ...metadata,
    importInputVersion: CURRENT_IMPORT_INPUT_VERSION,
  };
}

export function prepareMusicXmlForPlaybackBytes(bytes: Uint8Array): PreparedMusicXml {
  // Keep the previous UTF-8 decoder's handling of a remaining leading BOM.
  return prepareScore(readSingleMusicXmlSource(bytes).replace(/^\uFEFF/, ''));
}

export function prepareMusicXmlDocumentForPlaybackBytes(bytes: Uint8Array): PreparedMusicXmlDocument {
  const document = readMusicXmlDocument(bytes);
  const scores = document.sources.map(prepareScore);
  return document.opus ? { kind: 'opus', importInputVersion: 'flat-local-opus-v1', bytes: new Uint8Array(), scores } : scores[0];
}

/** Unknown formats must be recompiled from original bytes, never normalized blindly. */
export function musicXmlImportBytes(prepared: PreparedMusicXml): Uint8Array {
  if (!isCompatibleMusicXmlPreparation(prepared)) throw new IncompatibleMusicXmlPreparationError();
  return prepared.importInputVersion === CURRENT_IMPORT_INPUT_VERSION
    ? prepared.bytes
    : normalizeLegacyMusicXml(prepared.bytes);
}
