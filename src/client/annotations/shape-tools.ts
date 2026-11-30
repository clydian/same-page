import type { AnnotationPayload } from "../../shared/annotations";

export const symbolTools = ["line", "slur", "breath", "arrow", "crescendo", "decrescendo"] as const;
export const shapeTools = ["rectangle", "ellipse", ...symbolTools] as const;
export type SymbolTool = typeof symbolTools[number];
export type ShapeTool = typeof shapeTools[number];

export function isShapeTool(tool: string): tool is ShapeTool {
  return shapeTools.some(shape => shape === tool);
}

type Ink = Extract<AnnotationPayload, { kind: "ink" }>;
type Point = Pick<Ink["points"][number], "x" | "y">;

// Work in units of page width so a rotated page doesn't stretch the arrowhead
// or the breath mark. Store one continuous centerline in the existing ink format.
export function symbolPoints(tool: SymbolTool, start: Point, end: Point, ratio: number): Ink["points"] {
  const a = { x: start.x, y: start.y / ratio };
  const b = { x: end.x, y: end.y / ratio };
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const height = 1 / ratio;
  if (tool === "breath") {
    if (length > .012) return [];
    const x = clamp(a.x, .012, 1 - .012);
    const half = Math.min(.009, height / 2);
    const y = clamp(a.y, half, height - half);
    return sample([{ x: x - .012, y: y - half }, { x, y: y + half }, { x: x + .012, y: y - half }], ratio);
  }
  if (length < .006) return [];
  if (tool === "line") return sample([a, b], ratio);
  if (tool === "arrow") {
    const dx = (b.x - a.x) / length, dy = (b.y - a.y) / length;
    const size = Math.min(.026, length * .4);
    const back = { x: b.x - dx * size, y: b.y - dy * size };
    const wing = (sign: number) => ({ x: back.x - dy * size * .55 * sign, y: back.y + dx * size * .55 * sign });
    return sample([a, b, wing(1), b, wing(-1)], ratio);
  }
  if (tool === "slur") {
    const rise = Math.min(.035, length * .14, (a.y + b.y) / 4);
    const arc = Array.from({ length: 33 }, (_, i) => {
      const t = i / 32;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t - 4 * t * (1 - t) * rise };
    });
    return sample(arc, ratio);
  }
  const [left, right] = a.x <= b.x ? [a, b] : [b, a];
  if (right.x - left.x < .006) return [];
  const tip = tool === "crescendo" ? left : right;
  const opening = tool === "crescendo" ? right : left;
  const half = Math.min(.06, height / 2, Math.max(.009, Math.abs(b.y - a.y) / 2));
  const y = clamp((a.y + b.y) / 2, half, height - half);
  return sample([{ x: opening.x, y: y - half }, { x: tip.x, y }, { x: opening.x, y: y + half }], ratio);
}

function sample(vertices: Point[], ratio: number): Point[] {
  const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
  const total = vertices.slice(1).reduce((sum, vertex, i) => sum + distance(vertices[i]!, vertex), 0);
  const spacing = Math.max(.0025, total / (5000 - vertices.length));
  const points: Point[] = [];
  for (const [index, vertex] of vertices.entries()) {
    const previous = vertices[index - 1];
    if (previous) {
      // Keep tightly spaced samples around corners for the legacy ink renderer.
      const steps = Math.ceil(distance(previous, vertex) / spacing);
      for (let i = 1; i < steps; i++) {
        const t = i / steps;
        points.push({ x: previous.x + (vertex.x - previous.x) * t, y: previous.y + (vertex.y - previous.y) * t });
      }
    }
    points.push(vertex);
  }
  return points.map(({ x, y }) => ({ x: clamp(x, 0, 1), y: clamp(y * ratio, 0, 1) }));
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}
