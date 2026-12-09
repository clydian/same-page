import { attributes, childNodes as children, parseOrderedMusicXml, tagName as tag, writeOrderedMusicXml, type OrderedNode as Node } from './musicxml-ordered.ts';

export function normalizeMusicXmlRepeatEndings(bytes: Uint8Array): Uint8Array {
  const tree = parseOrderedMusicXml(new TextDecoder().decode(bytes));
  return mirrorMusicXmlRepeatEndings(tree) ? writeOrderedMusicXml(tree) : bytes;
}

/** alphaTab 1.8.4 overwrites global volta flags while reading later parts.
 * Mirror only ending markers in the disposable playback input, keeping the
 * user's original bytes, pitches, durations and per-part bar styles intact. */
export function mirrorMusicXmlRepeatEndings(tree: Node[]): boolean {
  const root = tree.find(node => tag(node) === 'score-partwise');
  if (!root) return false;
  const parts = children(root, 'score-partwise').filter(node => tag(node) === 'part');
  if (parts.length < 2) return false;
  const measures = parts.map(part => children(part, 'part').filter(node => tag(node) === 'measure'));
  const endings = new Map<number, Map<string, Node[]>>();
  for (const part of measures) part.forEach((measure, index) => {
    for (const barline of children(measure, 'measure').filter(node => tag(node) === 'barline')) {
      const markers = children(barline, 'barline').filter(node => tag(node) === 'ending');
      if (!markers.length) continue;
      const byLocation = endings.get(index) ?? new Map<string, Node[]>();
      const location = attributes(barline)['@_location'] ?? 'right';
      const collected = byLocation.get(location) ?? [];
      for (const marker of markers) if (!collected.some(existing =>
        attributes(existing)['@_number'] === attributes(marker)['@_number'] &&
        attributes(existing)['@_type'] === attributes(marker)['@_type'])) collected.push(marker);
      byLocation.set(location, collected);
      endings.set(index, byLocation);
    }
  });
  if (!endings.size) return false;
  let changed = false;
  for (const part of measures) part.forEach((measure, index) => {
    const content = children(measure, 'measure');
    for (const [location, markers] of endings.get(index) ?? []) {
      let barline = content.find(node => tag(node) === 'barline' && (attributes(node)['@_location'] ?? 'right') === location);
      if (!barline) {
        barline = { barline: [], ':@': { '@_location': location } };
        if (location === 'left') content.unshift(barline); else content.push(barline);
      }
      const barContent = children(barline, 'barline');
      for (const marker of markers) {
        if (barContent.some(node => tag(node) === 'ending' &&
          attributes(node)['@_number'] === attributes(marker)['@_number'] &&
          attributes(node)['@_type'] === attributes(marker)['@_type'])) continue;
        const repeat = barContent.findIndex(node => tag(node) === 'repeat');
        barContent.splice(repeat < 0 ? barContent.length : repeat, 0, structuredClone(marker));
        changed = true;
      }
    }
  });
  return changed;
}
