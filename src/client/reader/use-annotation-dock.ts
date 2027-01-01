import { useEffect, useState } from "react";

export type Point = { x: number; y: number };
type Edge = "bottom" | "left" | "right";
type Choice = { point?: Point; edge?: Edge };
export const fraction = (n: number) => Math.max(0, Math.min(1, n));

function readChoice(key: string): Choice {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (typeof saved === "number") return { point: { x: .5, y: fraction(saved) } };
    const { point, edge } = saved ?? {};
    return {
      point: Number.isFinite(point?.x) && Number.isFinite(point?.y) ? { x: fraction(point.x), y: fraction(point.y) } : undefined,
      edge: edge === "left" || edge === "right" || edge === "bottom" ? edge : undefined,
    };
  } catch { return {}; }
}

// The reader keeps its inset while text input or a gesture temporarily hides the controls.
export function useAnnotationDock(owner: string) {
  const key = `note-toolbar-position:${owner}`;
  const [saved, setSaved] = useState(() => ({ key, choice: readChoice(key) }));
  const current = saved.key === key ? saved : { key, choice: readChoice(key) };
  if (current !== saved) setSaved(current);
  const [query] = useState(() => window.matchMedia("(min-width: 740px) and (min-height: 380px) and (orientation: landscape)"));
  const [wide, setWide] = useState(query.matches);
  useEffect(() => {
    const update = () => setWide(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, [query]);
  const { point, edge } = current.choice;
  const save = (choice: Choice) => {
    setSaved({ key, choice });
    try { localStorage.setItem(key, JSON.stringify(choice)); } catch { /* Keep this reader's choice. */ }
  };
  return { point, edge: edge && !wide ? "bottom" as const : edge, wide, save };
}
