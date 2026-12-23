import { expect, test } from "vitest";
import { extract, parseScore, openScore } from "../../worker/assistant/passage";

test("numbered pickup, changed key and time, spelled simultaneous notes, later onset", () => {
  const note = (step: string, alter: number, voice: number) =>
    `<note><pitch><step>${step}</step><alter>${alter}</alter><octave>4</octave></pitch><duration>1</duration><voice>${voice}</voice></note>`;
  const xml = `<score-partwise><part-list><score-part id="P1"><part-name>Test</part-name></score-part></part-list><part id="P1"><measure number="0"><attributes>
    <divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><key><fifths>0</fifths></key></attributes>${note("A", 0, 1)}</measure>
    <measure number="3a"><attributes><time><beats>3</beats><beat-type>8</beat-type></time><key><fifths>-1</fifths></key></attributes>
    ${note("B", -1, 1)}<backup><duration>1</duration></backup>${note("F", 1, 2)}${note("C", 0, 2)}</measure></part></score-partwise>`;
  const bytes = new TextEncoder().encode(xml);
  expect(extract(parseScore(bytes), "3a")).toMatchObject({
    number: "3a",
    meter: "3/8",
    fifths: -1,
    notes: [
      { name: "F♯4", voice: "2", midi: 66 },
      { name: "B♭4", voice: "1", midi: 70 },
      { name: "C4", onset: 1, midi: 60 },
    ],
  });
  expect(extract(parseScore(bytes), "1")).toBeNull();
  expect(() => parseScore(bytes.slice(0, 120))).toThrow();
});

test("document positions survive pickups, ambiguous labels, rests and per-part divisions", () => {
  const parts = [2, 4].map((unit, part) => {
    const measures = Array.from({ length: 32 }, (_, i) => {
      const label = i === 2 ? "" : 'number="' + (i === 1 ? 0 : i) + '"';
      const attrs = i ? "" : `<attributes><divisions>${unit}</divisions></attributes>`;
      return `<measure ${label}>${attrs}<note><rest/><duration>${unit}</duration></note><note><pitch><step>${part ? "C" : "E"}</step><octave>4</octave></pitch><duration>${unit}</duration><voice>1</voice></note></measure>`;
    });
    return `<part id="p${part}">${measures.join("")}</part>`;
  });
  const xml = `<score-partwise><work><work-title>Duo</work-title></work><part-list><score-part id="p0"><part-name>Upper</part-name></score-part><score-part id="p1"><part-name>Lower</part-name></score-part></part-list>${parts.join("")}</score-partwise>`;
  const read = openScore(new TextEncoder().encode(xml));
  expect(read({ bars: ["0"] }, 20000).issue).toBe("invalid");
  const excerpt = read({ start: 1, count: 8 }, 20000);
  expect(excerpt.index).toMatchObject({
    title: "Duo",
    count: 32,
    parts: [{ name: "Upper" }, { name: "Lower" }],
  });
  expect(excerpt.bars?.map((b) => b.number)).toEqual(["#1", "#2", "#3", "3", "4", "5", "6", "7"]);
  expect(excerpt.measures?.[0].rests).toHaveLength(2);
  expect(excerpt.bars?.[0].notes.map((n) => [n.name, n.onset, n.duration])).toEqual([
    ["C4", 1, 1],
    ["E4", 1, 1],
  ]);
  expect(read({ bars: ["opening"] }, 20000).bars).toHaveLength(32);
  expect(read({ bars: ["ending"], count: 8 }, 20000).bars?.[0].number).toBe("24");
  const small = read({ start: 1 }, 700);
  expect(small.next).toBe(small.bars!.length + 1);
});
