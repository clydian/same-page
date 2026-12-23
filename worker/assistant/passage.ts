import { readSingleMusicXmlSource } from "@same-page/player/format";
import {
  attributes,
  childNodes,
  parseOrderedMusicXml,
  tagName,
  type OrderedNode,
} from "../../packages/player/src/musicxml-ordered";
import { measureNumber, passage, type Bars, type ScoreQuery } from "../../src/shared/score-assistant";

function children(node: OrderedNode, tag: string) {
  return childNodes(node, tagName(node)).filter((n) => tagName(n) === tag);
}
function value(node: OrderedNode, tag: string, fallback = "") {
  const field = children(node, tag)[0];
  return field ? String(childNodes(field, tag)[0]?.["#text"] ?? "") : fallback;
}

export const maxScoreBytes = 2 * 1024 * 1024;

function documentRoot(bytes: Uint8Array) {
  const xml = readSingleMusicXmlSource(bytes, maxScoreBytes);
  if (/<!ENTITY/i.test(xml)) throw Error("entity");
  const root = parseOrderedMusicXml(xml).find((n) => tagName(n) === "score-partwise");
  if (!root) throw Error("format");
  return root;
}

export function parseScore(bytes: Uint8Array) {
  return children(documentRoot(bytes), "part");
}

// Index inherited attributes once per file. Never align parts by the first
// matching printed number: pickups and repeated labels are common.
function indexParts(parts: OrderedNode[]) {
  if (!parts.length || parts.length > 64) throw Error("parts");
  return parts.map((part) => {
    let divisions = 0,
      meter: string | null = null,
      fifths: number | null = null,
      transposed = false;
    return children(part, "measure").map((measure) => {
      let timed = false,
        changed = false;
      for (const entry of childNodes(measure, "measure")) {
        const kind = tagName(entry);
        if (["note", "forward", "backup"].includes(kind)) timed = true;
        if (kind !== "attributes") continue;
        if (timed) changed = true;
        if (children(entry, "transpose").length) transposed = true;
        divisions = Number(value(entry, "divisions", String(divisions)));
        for (const time of children(entry, "time"))
          meter = value(time, "beats") + "/" + value(time, "beat-type");
        for (const key of children(entry, "key")) fifths = Number(value(key, "fifths", "NaN"));
      }
      const label = measureNumber.safeParse(attributes(measure)["@_number"]);
      return {
        measure,
        label: label.success ? label.data : null,
        divisions,
        meter,
        fifths,
        unsupported: changed || transposed,
      };
    });
  });
}
type Parts = ReturnType<typeof indexParts>;
function readBar(parts: Parts, position: number, number: string, timing = false) {
  const notes: Bars[number]["notes"] = [];
  const rests: string[] = [];
  let quarters = 0;
  const first = parts[0][position];
  for (const [index, part] of parts.entries()) {
    const m = part[position];
    if (
      !m ||
      m.unsupported ||
      !(m.divisions > 0) ||
      !Number.isFinite(m.divisions) ||
      m.meter !== first.meter ||
      m.fifths !== first.fifths ||
      (m.label && first.label && m.label !== first.label)
    )
      throw Error("context");
    const id = "P" + (index + 1);
    let cursor = 0,
      previous = -1;
    for (const entry of childNodes(m.measure, "measure")) {
      const kind = tagName(entry);
      if (kind !== "note" && kind !== "backup" && kind !== "forward") continue;
      if (children(entry, "grace").length) continue;
      const ticks = Number(value(entry, "duration"));
      if (!Number.isFinite(ticks) || ticks <= 0) throw Error("duration");
      if (kind !== "note") {
        cursor += kind === "backup" ? -ticks : ticks;
        if (cursor < 0) throw Error("timing");
        quarters = Math.max(quarters, cursor / m.divisions);
        previous = -1;
        continue;
      }
      if (!children(entry, "chord").length) {
        previous = cursor;
        cursor += ticks;
      }
      if (previous < 0) throw Error("onset");
      const onset = previous / m.divisions,
        duration = ticks / m.divisions;
      quarters = Math.max(quarters, onset + duration);
      const voice = value(entry, "voice", "1"),
        staff = value(entry, "staff", "1");
      if (children(entry, "rest").length) {
        rests.push([id, staff, voice, onset, duration].join(":"));
        continue;
      }
      const pitch = children(entry, "pitch")[0];
      if (!pitch) throw Error("pitch");
      const step = value(pitch, "step"),
        octave = Number(value(pitch, "octave", "NaN")),
        alter = Number(value(pitch, "alter", "0"));
      if (!/^[A-G]$/.test(step) || !Number.isInteger(alter) || Math.abs(alter) > 2) throw Error("pitch");
      const accidental = ["♭♭", "♭", "", "♯", "♯♯"][alter + 2];
      const midi = (octave + 1) * 12 + "C D EF G A B".indexOf(step) + alter;
      const tied = timing && children(entry, "tie").some((t) => attributes(t)["@_type"] === "stop");
      notes.push({
        ...(tied ? { tied: true as const } : {}),
        part: id,
        onset,
        voice,
        staff,
        name: step + accidental + octave,
        midi,
        duration,
      });
    }
  }
  const bar = passage.parse({
    number,
    meter: first.meter,
    fifths: first.fifths,
    divisions: 1,
    notes: notes.sort((a, b) => a.onset - b.onset || a.midi - b.midi),
  });
  return { bar, rests, quarters };
}

// Pre-SDK readers require a unique number and a complete meter and key.
export function extract(parts: OrderedNode[], number: string) {
  const indexed = indexParts(parts);
  const i = indexed[0].findIndex((m) => m.label === number);
  if (
    i < 0 ||
    indexed.some((part) => part[i]?.label !== number || part.filter((m) => m.label === number).length !== 1)
  )
    return null;
  const { bar } = readBar(indexed, i, number);
  if (bar.fifths === null || !bar.meter || bar.notes.length > 48) throw Error("context");
  return bar;
}

export function openScore(bytes: Uint8Array, timing = true) {
  const root = documentRoot(bytes),
    parts = children(root, "part"),
    indexed = indexParts(parts);
  const count = indexed[0].length;
  if (!count || indexed.some((part) => part.length !== count)) throw Error("parts");
  const names = new Map(
    children(children(root, "part-list")[0] ?? {}, "score-part").map((p) => [
      attributes(p)["@_id"],
      value(p, "part-name").slice(0, 80),
    ]),
  );
  const title = (value(children(root, "work")[0] ?? {}, "work-title") || value(root, "movement-title")).slice(
    0,
    160,
  );
  const labels = indexed[0].map((m) => m.label);
  const lookup = new Map<string, number>();
  labels.forEach((label, i) => {
    if (label) lookup.set(label, lookup.has(label) ? -1 : i);
  });
  const index = {
    title,
    count,
    parts: parts.map((p, i) => ({ part: "P" + (i + 1), name: names.get(attributes(p)["@_id"]) })),
    first: labels[0],
    last: labels.at(-1),
  };
  return (query: ScoreQuery, budget: number) => {
    const { bars = [], start = 1, end, count: size } = query;
    const ending = bars.length === 1 && bars[0] === "ending";
    const range = !bars.length || ending || (bars.length === 1 && bars[0] === "opening");
    const from = ending ? Math.max(0, count - (size ?? count)) : start - 1;
    const until = Math.min(count, end ?? count, from + (size ?? count));
    const positions = range
      ? labels.slice(from, until).map((_, i) => from + i)
      : bars.map((n) => lookup.get(n) ?? -1);
    const summary = { ...index, from: from + 1, numbers: labels.slice(from, Math.min(until, from + 80)) };
    const result: Bars = [];
    const measures = [];
    let next: number | undefined;
    if (!positions.length || positions.includes(-1)) return { index: summary, issue: "invalid" as const };
    if (query.indexOnly) return { index: summary };
    for (const i of new Set(ending ? positions.reverse() : positions)) {
      const label = labels[i];
      const number = label && lookup.get(label) === i ? label : "#" + (i + 1);
      let item;
      try {
        const { bar, rests, quarters } = readBar(indexed, i, number, timing);
        item = {
          position: i + 1,
          number: label,
          meter: bar.meter,
          fifths: bar.fifths,
          notes: bar.notes.map((n) => [n.part, n.staff, n.voice, n.onset, n.duration, n.name].join(":")),
          rests: rests.length ? rests : undefined,
        };
        budget -= JSON.stringify(item).length;
        if (budget < 0) {
          next = i + 1;
          break;
        }
        result.push(timing ? { ...bar, position: i + 1, quarters: quarters || undefined } : bar);
      } catch {
        item = { position: i + 1, number: label, unavailable: true };
        budget -= JSON.stringify(item).length;
        if (budget < 0) {
          next = i + 1;
          break;
        }
      }
      measures.push(item);
    }
    if (ending) {
      result.reverse();
      measures.reverse();
    }
    return {
      index: summary,
      measures,
      bars: result.length ? result : undefined,
      issue: result.length === measures.length && result.length ? undefined : ("parse" as const),
      next,
    };
  };
}
