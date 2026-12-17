import { Grid2X2, Maximize2, Minus, X } from "lucide-react";
import { lazy, Suspense, useRef, useState } from "react";
import { Button, Tooltip, TooltipTrigger } from "react-aria-components";
import { useMessages } from "../../i18n";
import { MechanicalMetronome, MusicLookup, PianoKeys, PitchTrace } from "../components/tool-icons";
import { useInputVisibility } from "../platform/use-input-visibility";
import { useExitLayer } from "../navigation/navigation-context";
import "./reader-tools.css";

const tools = {
  piano: { Icon: PianoKeys, Panel: lazy(() => import("./reader-piano")) },
  pitch: { Icon: PitchTrace, Panel: lazy(() => import("./reader-pitch")) },
  glossary: { Icon: MusicLookup, Panel: lazy(() => import("./reader-glossary")) },
  metronome: { Icon: MechanicalMetronome, Panel: lazy(() => import("../metronome/metronome")) },
};
type ReaderTool = keyof typeof tools;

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

// Selection belongs to this PDF reading session. Chrome only changes visibility.
export function ReaderTools({ compact, chromeVisible, obscured, onRead }: {
  compact: boolean; chromeVisible: boolean; obscured: boolean; onRead: () => void;
}) {
  const [selected, select] = useState<ReaderTool | null>(null);
  return <>
    {chromeVisible && !obscured && <ReaderToolLauncher compact={compact} selected={selected}
      onSelect={tool => { select(tool); onRead(); }} />}
    {selected && <ReaderToolPanel key={selected} tool={selected} hidden={chromeVisible || obscured}
      onClose={() => select(null)} />}
  </>;
}

function ReaderToolLauncher({ compact, selected, onSelect }: {
  compact: boolean; selected: ReaderTool | null; onSelect: (tool: ReaderTool) => void;
}) {
  const t = useMessages("reader");
  const labels = useToolLabels();
  const [expanded, setExpanded] = useState(false);
  useExitLayer(compact && expanded, "overlay", () => { setExpanded(false); return true; });
  return <div className="reader-tool-rail" role="group" aria-label={t("tools")} data-no-native-selection
    onKeyDown={event => { if (event.key === "Escape") setExpanded(false); }}>
    {(Object.keys(tools) as ReaderTool[]).map(tool => {
      if (compact && !expanded && tool !== selected) return null;
      const { Icon } = tools[tool];
      return <TooltipTrigger key={tool}>
        <Button aria-label={labels[tool]} aria-pressed={selected === tool} onPress={() => onSelect(tool)}>
          <Icon size={21} aria-hidden="true" />
        </Button>
        <Tooltip className="practice-tooltip" placement="right">{labels[tool]}</Tooltip>
      </TooltipTrigger>;
    })}
    {compact && <Button aria-label={t("tools")} aria-expanded={expanded} onPress={() => setExpanded(!expanded)}>
      {expanded ? <X size={21} /> : <Grid2X2 size={20} aria-hidden="true" />}
    </Button>}
  </div>;
}

const clamp = (fraction: number) => Math.max(0, Math.min(1, fraction));

function ReaderToolPanel({ tool, hidden, onClose }: { tool: ReaderTool; hidden: boolean; onClose: () => void }) {
  const t = useMessages("reader");
  const label = useToolLabels()[tool];
  const { Panel } = tools[tool];
  const bounds = useInputVisibility("overlay");
  const panel = useRef<HTMLElement>(null);
  const grab = useRef<{ pointer: number; x: number; y: number } | null>(null);
  // The same fraction of the available travel survives rotation and keyboard resize.
  const [{ x, y }, move] = useState({ x: .5, y: 1 });
  const vertical = tool === "piano";
  const canMinimize = tool === "pitch" || tool === "metronome";
  const [minimized, setMinimized] = useState(false);
  useExitLayer(!hidden, "overlay", () => { onClose(); return true; });

  return <div ref={bounds} className="reader-tool-bounds" hidden={hidden}>
    <section ref={panel} className="reader-tool-panel" role="dialog" aria-label={label} data-tool={tool} data-minimized={minimized || undefined}
      style={{ left: `${x * 100}%`, top: `${y * 100}%`, transform: `translate(${-x * 100}%, ${-y * 100}%)` }}
      onKeyDown={event => { if (event.key === "Escape" && !event.defaultPrevented) onClose(); }}>
      <header data-no-native-selection>
        <strong>{label}</strong>
        <div className="reader-tool-grip" role="slider" tabIndex={0} aria-label={t(vertical ? "moveToolVertically" : "moveTool")}
          aria-orientation="vertical" aria-valuenow={Math.round((1 - y) * 100)}
          aria-valuetext={vertical ? undefined : `↔ ${Math.round(x * 100)}%, ↕ ${Math.round((1 - y) * 100)}%`}
          onKeyDown={event => {
            const nextY = { ArrowUp: y - .1, ArrowDown: y + .1, Home: 1, End: 0 }[event.key];
            const nextX = vertical ? undefined : { ArrowLeft: x - .1, ArrowRight: x + .1 }[event.key];
            if (nextX === undefined && nextY === undefined) return;
            event.preventDefault();
            move({ x: clamp(nextX ?? x), y: clamp(nextY ?? y) });
          }}
          onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0 || !panel.current) return;
            const rect = panel.current.getBoundingClientRect();
            grab.current = { pointer: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onLostPointerCapture={event => { if (grab.current?.pointer === event.pointerId) grab.current = null; }}
          onPointerMove={event => {
            if (grab.current?.pointer !== event.pointerId || !panel.current?.parentElement) return;
            const rect = panel.current.parentElement.getBoundingClientRect();
            const size = panel.current.getBoundingClientRect();
            move({
              x: vertical || rect.width <= size.width ? x : clamp((event.clientX - rect.left - grab.current.x) / (rect.width - size.width)),
              y: rect.height <= size.height ? y : clamp((event.clientY - rect.top - grab.current.y) / (rect.height - size.height)),
            });
          }} />
        {canMinimize && <Button aria-label={t(minimized ? "expandTool" : "minimizeTool", { tool: label })}
          aria-expanded={!minimized} onPress={() => setMinimized(value => !value)}>
          {minimized ? <Maximize2 size={17} /> : <Minus size={20} />}
        </Button>}
        <Button autoFocus aria-label={t("close")} onPress={onClose}><X size={21} /></Button>
      </header>
      <Suspense fallback={<div className="reader-tool-loading" role="status">{t("preparing")}</div>}><Panel hidden={hidden} minimized={minimized} /></Suspense>
    </section>
  </div>;
}
