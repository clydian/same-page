import { readSingleMusicXmlSource } from "@same-page/player/format";
import {
  attributes,
  childNodes,
  parseOrderedMusicXml,
  tagName,
  type OrderedNode,
} from "../../packages/player/src/musicxml-ordered";
import { measureNumber, passage } from "../../src/shared/score-assistant";

function children(node: OrderedNode, tag: string) {
  return childNodes(node, tagName(node)).filter((n) => tagName(n) === tag);
}
function value(node: OrderedNode, tag: string, fallback = "") {
  const field = children(node, tag)[0];
  return field ? String(childNodes(field, tag)[0]?.["#text"] ?? "") : fallback;
}

export const maxScoreBytes = 2 * 1024 * 1024;

// One explicitly numbered measure. Keep all onsets in divisions. Reject ambiguous
// numbering, unsupported transpositions and divergent part contexts.
export function parseScore(bytes: Uint8Array) {
  const xml = readSingleMusicXmlSource(bytes, maxScoreBytes);
  if (/<!ENTITY/i.test(xml)) throw Error("entity");
  const root = parseOrderedMusicXml(xml).find((n) => tagName(n) === "score-partwise");
  if (!root) throw Error("format");
  const parts = children(root, "part");
  if (!parts.length || parts.length > 32) throw Error("parts");
  return parts;
}

export function extract(parts: OrderedNode[], number: string) {
  const notes = [];
  let common;
  for (const [index, part] of parts.entries()) {
    const measures = children(part, "measure");
    const matches = measures.filter((m) => attributes(m)["@_number"] === number);
    if (matches.length !== 1) return null;
    let divisions = 0,
      meter = "",
      fifths = NaN;
    for (const measure of measures) {
      let cursor = 0,
        previous = -1;
      for (const entry of childNodes(measure, "measure")) {
        const kind = tagName(entry);
        if (kind === "attributes") {
          if (children(entry, "transpose").length || cursor) throw Error("context");
          divisions = Number(value(entry, "divisions", String(divisions)));
          for (const time of children(entry, "time"))
            meter = value(time, "beats") + "/" + value(time, "beat-type");
          for (const key of children(entry, "key")) fifths = Number(value(key, "fifths", "NaN"));
        }
        if (measure !== matches[0]) continue;
        if (kind === "backup" || kind === "forward") {
          cursor += (kind === "backup" ? -1 : 1) * Number(value(entry, "duration", "NaN"));
          if (!(cursor >= 0)) throw Error("timing");
          previous = -1;
        }
        if (kind !== "note" || children(entry, "grace").length) continue;
        const duration = Number(value(entry, "duration"));
        if (!(duration > 0)) throw Error("duration");
        if (!children(entry, "chord").length) {
          previous = cursor;
          cursor += duration;
        }
        if (previous < 0) throw Error("onset");
        if (children(entry, "rest").length) continue;
        const pitch = children(entry, "pitch")[0];
        if (!pitch) throw Error("pitch");
        const step = value(pitch, "step"),
          octave = Number(value(pitch, "octave", "NaN"));
        const alter = Number(value(pitch, "alter", "0"));
        if (!/^[A-G]$/.test(step) || !Number.isInteger(alter)) throw Error("pitch");
        const accidental = ["♭♭", "♭", "", "♯", "♯♯"][alter + 2];
        const midi = (octave + 1) * 12 + "C D EF G A B".indexOf(step) + alter;
        notes.push({
          part: "P" + (index + 1),
          onset: previous,
          voice: value(entry, "voice", "1"),
          staff: value(entry, "staff", "1"),
          name: step + accidental + octave,
          midi,
          duration,
        });
      }
      if (measure === matches[0]) break;
    }
    if (common && (common.divisions !== divisions || common.meter !== meter || common.fifths !== fifths))
      throw Error("parts");
    common = { divisions, meter, fifths };
  }
  return passage.parse({
    number,
    ...common,
    notes: notes.sort((a, b) => a.onset - b.onset || a.midi - b.midi),
  });
}

// Resolve relative ranges against actual document order, including pickups.
export function scoreExcerpt(bytes: Uint8Array, request: string[]) {
  try {
    const parts = parseScore(bytes);
    const numbers = children(parts[0], "measure").map((m) => attributes(m)["@_number"]);
    if (!numbers.length || numbers.some((n) => !measureNumber.safeParse(n).success)) throw Error("numbering");
    if (
      parts.some((p) =>
        children(p, "measure").some((m) =>
          children(m, "attributes").some((a) => children(a, "transpose").length),
        ),
      )
    )
      throw Error("transpose");
    const selected =
      request.length === 1 && request[0] === "opening"
        ? numbers.slice(0, 2)
        : request.length === 1 && request[0] === "ending"
          ? numbers.slice(-2)
          : request;
    const index = { parts: parts.length, count: numbers.length, first: numbers[0], last: numbers.at(-1) };
    if (new Set(selected).size !== selected.length) return { issue: "invalid" as const };
    const bars = selected.map((n) => extract(parts, n));
    if (bars.some((b) => !b)) return { issue: "invalid" as const };
    return { index, bars: bars.filter((b) => b !== null) };
  } catch {
    return { issue: "parse" as const };
  }
}
