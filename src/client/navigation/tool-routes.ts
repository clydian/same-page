import { preloadRoute } from "./preload-route";

export const musicToolRoutes = {
  pitch: preloadRoute(() => import("../pitch-monitor/pitch-monitor-page")),
  metronome: preloadRoute(() => import("../metronome/metronome-page")),
  glossary: preloadRoute(() => import("../music-glossary/music-glossary-page")),
  piano: preloadRoute(() => import("../piano/piano-page")),
};
