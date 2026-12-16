import { Grid2X2, X } from "lucide-react";
import { lazy, Suspense, useRef, useState } from "react";
import { Button } from "react-aria-components";
import { useMessages } from "../../i18n";
import { MechanicalMetronome, MusicLookup, PianoKeys, PitchTrace } from "../components/tool-icons";
import { useInputVisibility } from "../platform/use-input-visibility";
import { useExitLayer } from "../navigation/navigation-context";
import "./reader-tools.css";

const tools = {
  piano: { Icon: PianoKeys, Panel: lazy(() => import("./reader-piano")) },
  pitch: { Icon: PitchTrace, Panel: lazy(() => import("./reader-pitch")) },
  glossary: { Icon: MusicLookup, Panel: lazy(() => import("./reader-glossary")) },
  metronome: { Icon: MechanicalMetronome, Panel: lazy(() => import("./reader-metronome")) },
};
export type ReaderTool = keyof typeof tools;

function useToolLabels() {
  const practice = useMessages("practice");
  const glossary = useMessages("glossary");
  return {
    piano: practice("piano.title"),
    pitch: practice("pitchMonitor.title"),
    glossary: glossary("title"),
    metronome: practice("metronome"),
  };
}

export function ReaderToolLauncher({ compact, onSelect }: { compact: boolean; onSelect: (tool: ReaderTool) => void }) {
  const t = useMessages("reader");
  const labels = useToolLabels();
  const [expanded, setExpanded] = useState(false);
  useExitLayer(compact && expanded, "overlay", () => { setExpanded(false); return true; });
  return <div className="reader-tool-rail" role="group" aria-label={t("tools")} data-no-native-selection
    onKeyDown={event => { if (event.key === "Escape") setExpanded(false); }}>
    {(!compact || expanded) && (Object.keys(tools) as ReaderTool[]).map(tool => {
      const { Icon } = tools[tool];
      return <Button key={tool} aria-label={labels[tool]} onPress={() => onSelect(tool)}>
        <Icon size={21} aria-hidden="true" />
      </Button>;
    })}
    {compact && <Button aria-label={t("tools")} aria-expanded={expanded} onPress={() => setExpanded(!expanded)}>
      {expanded ? <X size={21} /> : <Grid2X2 size={20} aria-hidden="true" />}
    </Button>}
  </div>;
}

export function ReaderToolPanel({ tool, onClose }: { tool: ReaderTool; onClose: () => void }) {
  const t = useMessages("reader");
  const label = useToolLabels()[tool];
  const { Panel } = tools[tool];
  const bounds = useInputVisibility("overlay");
  const panel = useRef<HTMLElement>(null);
  const grab = useRef<{ pointer: number; offset: number } | null>(null);
  // The same fraction of the available travel survives rotation and keyboard resize.
  const [position, setPosition] = useState(1);
  const move = (fraction: number) => setPosition(Math.max(0, Math.min(1, fraction)));
  useExitLayer(true, "overlay", () => { onClose(); return true; });

  return <div ref={bounds} className="reader-tool-bounds">
    <section ref={panel} className="reader-tool-panel" role="dialog" aria-label={label} data-tool={tool}
      style={{ top: `${position * 100}%`, transform: `translateY(${-position * 100}%)` }}
      onKeyDown={event => { if (event.key === "Escape") onClose(); }}>
      <header data-no-native-selection>
        <strong>{label}</strong>
        <div className="reader-tool-grip" role="slider" tabIndex={0} aria-label={t("moveToolVertically")}
          aria-orientation="vertical" aria-valuenow={Math.round((1 - position) * 100)}
          onKeyDown={event => {
            const next = { ArrowUp: position - .1, ArrowDown: position + .1, Home: 1, End: 0 }[event.key];
            if (next === undefined) return;
            event.preventDefault();
            move(next);
          }}
          onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0 || !panel.current) return;
            grab.current = { pointer: event.pointerId, offset: event.clientY - panel.current.getBoundingClientRect().top };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onLostPointerCapture={event => { if (grab.current?.pointer === event.pointerId) grab.current = null; }}
          onPointerMove={event => {
            if (grab.current?.pointer !== event.pointerId || !panel.current?.parentElement) return;
            const rect = panel.current.parentElement.getBoundingClientRect();
            const travel = rect.height - panel.current.getBoundingClientRect().height;
            if (travel > 0) move((event.clientY - rect.top - grab.current.offset) / travel);
          }} />
        <Button autoFocus aria-label={t("close")} onPress={onClose}><X size={21} /></Button>
      </header>
      <Suspense fallback={<div className="reader-tool-loading" role="status">{t("preparing")}</div>}><Panel /></Suspense>
    </section>
  </div>;
}
