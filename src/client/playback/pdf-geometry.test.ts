import { expect, it } from 'vitest';
import { detectSystems, matchSystem, readPrintLayout } from './pdf-geometry';

it('preserves an implicit pickup and print breaks, rejecting missing widths and inconsistent parts', () => {
  const part =
    '<part><measure implicit="yes" number="0" width="40"/><measure number="1" width="120"/>' +
    '<measure number="2" width="90"><print new-page="yes"/></measure><measure number="3" width="110"/></part>';
  const xml = '<score-partwise>' + part + part + '</score-partwise>';
  expect(readPrintLayout(xml)).toEqual({ staves: 2, pages: [[[40, 120]], [[90, 110]]] });
  expect(readPrintLayout(xml.replace('width="90"', ''))).toBeNull();
  expect(readPrintLayout(xml.replace('number="1"', 'number="other"'))).toBeNull();
});

it('requires independent vertical evidence across staves and rejects displaced boundaries at equal counts', () => {
  const width = 500,
    height = 240;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const ink = (x: number, y: number) => data.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
  for (const top of [20, 120]) {
    for (let y = top; y <= top + 32; y++) {
      for (const x of [50, 150, 450]) ink(x, y);
      if (top === 20) ink(350, y);
      if ((y - top) % 8 === 0) for (let x = 50; x <= 450; x++) ink(x, y);
    }
  }
  const [row] = detectSystems({ width, height, data } as ImageData, 2);
  expect(row.xs).toEqual([0.1, 0.3, 0.9]);
  expect(matchSystem(row, [1, 3], 2)?.[1]).toMatchObject({ page: 2, left: 0.3, right: 0.9 });
  expect(matchSystem(row, [3, 1], 2)).toBeNull();
  expect(matchSystem(row, [1, 1, 2], 2)).toBeNull();
});
