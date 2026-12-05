import { polygonContains } from "d3-polygon";
import { annotationBounds } from "./object-movement";
import type { AnnotationPayload } from "../../shared/annotations";

type Point = [x: number, y: number];
const GEOMETRY_EPSILON = 1e-7;

export class AnnotationLasso {
  readonly points: Point[];

  constructor(readonly pointerId: number, private readonly start: PointerEventSample, bounds: DOMRect) {
    this.points = [pagePoint(start, bounds)];
  }

  track(sample: PointerEventSample, bounds: DOMRect) {
    if (!bounds.width || !bounds.height) return;
    if (this.points.length === 1 && Math.hypot(sample.clientX - this.start.clientX, sample.clientY - this.start.clientY) <= 6) return;
    const point = pagePoint(sample, bounds);
    const previous = this.points.at(-1)!;
    if (point[0] !== previous[0] || point[1] !== previous[1]) this.points.push(point);
  }

  outline() {
    return this.points.length > 1 ? `M${this.points.map(([x, y]) => `${x * 1000},${y * 1000}`).join("L")}Z` : null;
  }

  enclosesRegion() {
    const [first, second] = this.points;
    return !!second && this.points.slice(2).some(point => Math.abs(cross(point, first, second)) > GEOMETRY_EPSILON);
  }

  contains(payload: AnnotationPayload) {
    // Use the note's anchor (the center of its bounds for shapes and ink).
    // The closing segment counts, including a center exactly on an edge.
    const { left, top, right, bottom } = annotationBounds(payload);
    const center: Point = [(left + right) / 2, (top + bottom) / 2];
    return polygonContains(this.points, center) ||
      this.points.some((point, index) => onSegment(center, point, this.points[(index + 1) % this.points.length]));
  }
}

type PointerEventSample = Pick<PointerEvent, "clientX" | "clientY">;
function pagePoint({ clientX, clientY }: PointerEventSample, bounds: DOMRect): Point {
  return [unit((clientX - bounds.left) / bounds.width), unit((clientY - bounds.top) / bounds.height)];
}

function unit(value: number) { return Math.max(0, Math.min(1, value)); }

function onSegment(point: Point, start: Point, end: Point) {
  if (Math.abs(cross(point, start, end)) >= GEOMETRY_EPSILON) return false;
  const [x, y] = point;
  const [ax, ay] = start;
  const [bx, by] = end;
  return x >= Math.min(ax, bx) - GEOMETRY_EPSILON && x <= Math.max(ax, bx) + GEOMETRY_EPSILON &&
    y >= Math.min(ay, by) - GEOMETRY_EPSILON && y <= Math.max(ay, by) + GEOMETRY_EPSILON;
}

function cross([x, y]: Point, [ax, ay]: Point, [bx, by]: Point) {
  return (x - ax) * (by - ay) - (y - ay) * (bx - ax);
}
