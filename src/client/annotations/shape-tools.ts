import type { AnnotationPayload } from "../../shared/annotations";

export const symbolTools = ["line", "slur", "breath", "arrow", "crescendo", "decrescendo"] as const;
export const shapeTools = ["rectangle", "ellipse", ...symbolTools] as const;
export type SymbolTool = typeof symbolTools[number];
export type ShapeTool = typeof shapeTools[number];

export const shapeIconPaths = {
  rectangle: "M3 5H21V19H3Z",
  ellipse: "M21 12a9 6 0 1 0-18 0 9 6 0 1 0 18 0Z",
  line: "M3 18L21 6",
  slur: "M3 16Q12 3 21 16",
  breath: "M6 7L12 17L18 7",
  arrow: "M3 19L20 5M12 5H20V13",
  crescendo: "M21 6L3 12L21 18",
  decrescendo: "M3 6L21 12L3 18",
} satisfies Record<ShapeTool, string>;

export function isShapeTool(tool: string): tool is ShapeTool {
  return shapeTools.some(shape => shape === tool);
}

type Ink = Extract<AnnotationPayload, { kind: "ink" }>;
type Point = Pick<Ink["points"][number], "x" | "y">;
export type ShapePayload = Ink | Extract<AnnotationPayload, { kind: "shape" }>;
export type ShapeGesture = { tool: ShapeTool; start: Point; ratio: number; style: Pick<Ink, "color" | "pageNumber" | "strokeWidth"> };

function dragBounds(a: Point, b: Point) {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
}

export function shapePayload({ tool, start, ratio, style }: ShapeGesture, end: Point): ShapePayload | null {
  if (tool === "rectangle" || tool === "ellipse") {
    const bounds = dragBounds(start, end);
    return bounds.width && bounds.height ? { ...style, kind: "shape", shape: tool, ...bounds } : null;
  }
  const points = symbolPoints(tool, start, end, ratio);
  return points.length ? { ...style, kind: "ink", points, brush: "pen", nib: "round", pressureMode: "uniform" } : null;
}

export function shapeBounds(payload: ShapePayload) {
  if (payload.kind === "shape") return payload;
  const xs = payload.points.map(point => point.x);
  const ys = payload.points.map(point => point.y);
  return dragBounds({ x: Math.min(...xs), y: Math.min(...ys) }, { x: Math.max(...xs), y: Math.max(...ys) });
}

// Use page-width units for stroke geometry and store the centerline as ink.
export function symbolPoints(tool: SymbolTool, start: Point, end: Point, ratio: number): Ink["points"] {
  const a = { x: start.x, y: start.y / ratio };
  const b = { x: end.x, y: end.y / ratio };
  const bounds = dragBounds(a, b);
  const length = Math.hypot(bounds.width, bounds.height);
  if (tool !== "breath" && length < .006) return [];
  if (tool === "line") return sample([a, b], ratio);
  if (tool === "arrow") {
    const dx = (b.x - a.x) / length, dy = (b.y - a.y) / length;
    const size = Math.min(.026, length * .4);
    const back = { x: b.x - dx * size, y: b.y - dy * size };
    const wing = (sign: number) => ({ x: back.x - dy * size * .55 * sign, y: back.y + dx * size * .55 * sign });
    return sample([a, b, wing(1), b, wing(-1)], ratio);
  }
  const hairpin = tool === "crescendo" || tool === "decrescendo";
  if (hairpin && bounds.width < .006) return [];
  const width = Math.max(tool === "breath" ? .024 : .006, bounds.width);
  const minimumHeight = tool === "slur" ? Math.min(.035, width * .14) : .018;
  const dragHeight = hairpin ? Math.min(.12, bounds.height) : bounds.height;
  const height = Math.min(1 / ratio, Math.max(minimumHeight, dragHeight));
  const left = clamp(bounds.x + (bounds.width - width) / 2, 0, 1 - width);
  const top = clamp(bounds.y + (bounds.height - height) / 2, 0, 1 / ratio - height);
  const right = left + width;
  const bottom = top + height;

  if (tool === "slur") {
    return sample(Array.from({ length: 33 }, (_, i) => {
      const t = i / 32;
      return { x: left + width * t, y: bottom - 4 * t * (1 - t) * height };
    }), ratio);
  }
  if (tool === "breath") {
    return sample([{ x: left, y: top }, { x: left + width / 2, y: bottom }, { x: right, y: top }], ratio);
  }
  const tip = tool === "crescendo" ? left : right;
  const opening = tool === "crescendo" ? right : left;
  return sample([{ x: opening, y: top }, { x: tip, y: top + height / 2 }, { x: opening, y: bottom }], ratio);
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
