import { expect, test } from "vitest";
import { extract, parseScore } from "../../worker/assistant/passage";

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
