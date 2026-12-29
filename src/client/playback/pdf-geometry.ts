// Positions refer to the displayed PDF.js viewport, never to reflowed notation.
export type MeasureBox = { page: number; left: number; top: number; right: number; bottom: number };
type Layout = { staves: number; pages: number[][][] };

export function readPrintLayout(xml: string): Layout | null {
  const root = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
  if (root.localName !== 'score-partwise') return null;
  const parts = Array.from(root.children).filter((node) => node.localName === 'part');
  const pages: number[][][] = [];
  let staves = 0;
  const labels: (string | null)[] = [];
  for (const part of parts) {
    const measures = Array.from(part.children).filter((node) => node.localName === 'measure');
    const count = Number(measures[0]?.querySelector('attributes > staves')?.textContent ?? 1);
    if (
      !Number.isInteger(count) ||
      count < 1 ||
      Array.from(part.querySelectorAll('attributes > staves')).some((s) => Number(s.textContent) !== count)
    )
      return null;
    staves += count;
    if (part !== parts[0] && measures.length !== labels.length) return null;
    for (const [i, measure] of measures.entries()) {
      if (measure.getAttribute('non-controlling') === 'yes' || measure.querySelector('multiple-rest')) return null;
      const label = measure.getAttribute('number');
      if (part !== parts[0]) {
        if (labels[i] !== label) return null;
        continue;
      }
      labels.push(label);
      const width = Number(measure.getAttribute('width'));
      if (!Number.isFinite(width) || width <= 0) return null;
      const print = measure.querySelector('print');
      const page = !i || print?.getAttribute('new-page') === 'yes';
      if (page) pages.push([]);
      if (page || print?.getAttribute('new-system') === 'yes') pages.at(-1)!.push([]);
      pages.at(-1)!.at(-1)!.push(width);
    }
  }
  // Single staves offer no independent barline votes.
  return staves >= 2 && staves <= 12 && labels.length >= 4 ? { staves, pages } : null;
}

function centers(size: number, test: (i: number) => boolean) {
  const points: number[] = [];
  for (let i = 0; i < size; i++) {
    if (!test(i)) continue;
    const start = i;
    while (i + 1 < size && test(i + 1)) i++;
    points.push(Math.floor((start + i) / 2));
  }
  return points;
}

export function detectSystems(image: ImageData, staves: number) {
  const { data, width, height } = image;
  const ink = new Uint8Array(width * height);
  const rows = new Uint16Array(height);
  for (let i = 0; i < ink.length; i++) {
    if (data[4 * i] + data[4 * i + 1] + data[4 * i + 2] < 510) {
      ink[i] = 1;
      rows[Math.floor(i / width)]++;
    }
  }
  const lines = centers(height, (y) => rows[y] > width * 0.43);
  const staff: [number, number][] = [];
  for (let i = 0; i + 4 < lines.length; i++) {
    const gaps = [0, 1, 2, 3].map((j) => lines[i + j + 1] - lines[i + j]);
    if (Math.min(...gaps) < 4 || Math.max(...gaps) - Math.min(...gaps) > 2) continue;
    staff.push([lines[i], lines[i + 4]]);
    i += 4;
  }
  if (staff.length % staves) throw new Error('incomplete_system');
  const systems = [];
  for (let i = 0; i < staff.length; i += staves) {
    const votes = new Uint8Array(width);
    for (const [top, bottom] of staff.slice(i, i + staves)) {
      const near = new Uint8Array(width);
      for (let x = 0; x < width; x++) {
        let hits = 0;
        for (let y = top; y <= bottom; y++) hits += ink[y * width + x];
        if (hits > 0.91 * (bottom - top + 1)) near.fill(1, Math.max(0, x - 2), x + 3);
      }
      for (let x = 0; x < width; x++) votes[x] += near[x];
    }
    const xs = centers(width, (x) => votes[x] >= staves * 0.8).map((x) => x / width);
    systems.push({ xs, top: staff[i][0] / height, bottom: staff[i + staves - 1][1] / height });
  }
  return systems;
}

export function matchSystem(system: ReturnType<typeof detectSystems>[number], widths: number[], page: number) {
  const { xs, top, bottom } = system;
  const start = xs[0],
    span = xs.at(-1)! - start;
  if (xs.length < widths.length + 1 || span < 0.43 || widths.length < 2) return null;
  // Even for a known source, reject a displacement over 0.3% of the system.
  // A rejected system leaves a hole, never an ordinal shift.
  const total = widths.reduce((a, b) => a + b, 0);
  const boxes: MeasureBox[] = [];
  let left = start,
    sum = 0;
  for (const width of widths) {
    sum += width;
    const target = start + (sum / total) * span;
    const right = xs.reduce((a, b) => (Math.abs(a - target) <= Math.abs(b - target) ? a : b));
    if (Math.abs(right - target) > span * 0.003 || right - left < span * 0.04) return null;
    boxes.push({ page, top, bottom, left, right });
    left = right;
  }
  return boxes;
}
