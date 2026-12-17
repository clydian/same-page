import { createLucideIcon } from "lucide-react";

export { Grid2X2 as ToolsGrid } from "lucide-react";

export const PitchTrace = createLucideIcon("pitch-trace", [
  ["path", { d: "M3 6h18M3 12h18M3 18h18", opacity: .35, strokeDasharray: "2 2.5", key: "guides" }],
  ["path", { d: "M3 16c2.3 0 2.8-5.5 5.1-5.5 2.1 0 2.5 3.5 4.5 3.5 2.3 0 2.8-6.5 5-6.5 1.5 0 2.1 1.4 3.4 1.4", key: "trace" }],
]);
export const MechanicalMetronome = createLucideIcon("mechanical-metronome", [
  ["path", { d: "M8.5 3h7l4.3 18H4.2ZM3 21h18", key: "case" }],
  ["path", { d: "m11 17 3.6-9.7m-2.8 2.9 3.7 1.4", key: "pendulum" }],
]);
export const MusicLookup = createLucideIcon("music-lookup", [
  ["circle", { cx: 10.5, cy: 10.5, r: 8, key: "lens" }],
  ["path", { d: "M16 16l5.5 5.5", key: "handle" }],
  ["circle", { cx: 9, cy: 12.5, r: 2, key: "notehead" }],
  ["path", { d: "M11 12.5v-6l3 2", key: "stem" }],
]);
export const PianoKeys = createLucideIcon("piano-keys", [
  ["rect", { x: 3, y: 3, width: 18, height: 18, rx: 2, key: "keys" }],
  ["path", { d: "M9 13v8M15 13v8", key: "dividers" }],
  ["path", { d: "M8 3v10h2V3M14 3v10h2V3", fill: "currentColor", key: "black-keys" }],
]);
