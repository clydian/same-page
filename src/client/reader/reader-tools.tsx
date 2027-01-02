import { Button, MenuItem, Modal, ModalOverlay, Popover } from "react-aria-components";
import { Dialog, Menu } from "../navigation/overlays";
import { ArrowUpToLine, ArrowDownToLine, MousePointer2, Grid2X2, Maximize2, Minus, X } from "lucide-react";
import { lazy, Suspense, useRef, useState } from "react";
import { ReaderToolButton } from "./reader-tool-button";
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
      return <ReaderToolButton key={tool} placement="right" aria-label={labels[tool]} aria-pressed={selected === tool} onPress={() => onSelect(tool)}>
        <Icon size={21} aria-hidden="true" />
      </ReaderToolButton>;
    })}
    {compact && <ReaderToolButton placement="right" aria-label={t("tools")} aria-expanded={expanded} onPress={() => setExpanded(!expanded)}>
      {expanded ? <X size={21} /> : <Grid2X2 size={20} aria-hidden="true" />}
    </ReaderToolButton>}
  </div>;
}

const clamp = (fraction: number) => Math.max(0, Math.min(1, fraction));

function ReaderToolPanel({ tool, hidden, onClose }: { tool: ReaderTool; hidden: boolean; onClose: () => void }) {
  const t = useMessages("reader");
  const label = useToolLabels()[tool];
  const { Panel } = tools[tool];
  const bounds = useInputVisibility("overlay");
  const panel = useRef<HTMLElement>(null);
  const grip = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  const [menu, setMenu] = useState(false);
  const [placing, setPlacing] = useState(false);
  const grab = useRef<{ pointer: number; startX: number; startY: number; x: number; y: number } | null>(null);
  // The same fraction of the available travel survives rotation and keyboard resize.
  const [{ x, y }, move] = useState({ x: .5, y: 1 });
  const vertical = tool === "piano";
  const canMinimize = tool === "pitch" || tool === "metronome";
  const [minimized, setMinimized] = useState(false);
  useExitLayer(!hidden, "overlay", () => { onClose(); return true; });

  const moveLabel = t(vertical ? "moveToolVertically" : "moveTool");

  function place(clientX: number, clientY: number, offsetX: number, offsetY: number) {
    if (!panel.current?.parentElement) return;
    const rect = panel.current.parentElement.getBoundingClientRect();
    const size = panel.current.getBoundingClientRect();
    move({
      x: vertical || rect.width <= size.width ? x : clamp((clientX - rect.left - offsetX) / (rect.width - size.width)),
      y: rect.height <= size.height ? y : clamp((clientY - rect.top - offsetY) / (rect.height - size.height)),
    });
  }

  return <div ref={bounds} className="reader-tool-bounds" hidden={hidden}>
    <section ref={panel} className="reader-tool-panel" role="dialog" aria-label={label} data-tool={tool} data-minimized={minimized || undefined}
      style={{ left: `${x * 100}%`, top: `${y * 100}%`, transform: `translate(${-x * 100}%, ${-y * 100}%)` }}
      onKeyDown={event => { if (event.key === "Escape" && !event.defaultPrevented) onClose(); }}>
      <header data-no-native-selection>
        <strong>{label}</strong>
        <button ref={grip} type="button" className="reader-tool-grip" aria-label={moveLabel}
          aria-haspopup="menu" aria-expanded={menu}
          onClick={event => { if (!event.detail || !moved.current) setMenu(true); }}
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
            moved.current = false;
            grab.current = { pointer: event.pointerId, startX: event.clientX, startY: event.clientY, x: event.clientX - rect.left, y: event.clientY - rect.top };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onLostPointerCapture={event => { if (grab.current?.pointer === event.pointerId) grab.current = null; }}
          onPointerMove={event => {
            const start = grab.current;
            if (start?.pointer !== event.pointerId) return;
            if (!moved.current && Math.hypot(event.clientX - start.startX, event.clientY - start.startY) < 4) return;
            moved.current = true;
            place(event.clientX, event.clientY, start.x, start.y);
          }} />
        {canMinimize && <ReaderToolButton placement="top" aria-label={t(minimized ? "expandTool" : "minimizeTool", { tool: label })}
          aria-expanded={!minimized} onPress={() => setMinimized(value => !value)}>
          {minimized ? <Maximize2 size={17} /> : <Minus size={20} />}
        </ReaderToolButton>}
        <ReaderToolButton placement="top" autoFocus aria-label={t("close")} onPress={onClose}><X size={21} /></ReaderToolButton>
      </header>
      <Suspense fallback={<div className="reader-tool-loading" role="status">{t("preparing")}</div>}><Panel hidden={hidden} minimized={minimized} /></Suspense>
    </section>
    <Popover className="annotation-dock-menu" triggerRef={grip} isOpen={!hidden && menu} onOpenChange={setMenu} placement="top" offset={6}>
      <Menu aria-label={moveLabel} onAction={id => {
        setMenu(false);
        if (id === "place") setPlacing(true);
        else move({ x, y: id === "top" ? 0 : 1 });
      }}>
        {y > 0 && <MenuItem id="top"><ArrowUpToLine size={18} />{t("toolTop")}</MenuItem>}
        {y < 1 && <MenuItem id="bottom"><ArrowDownToLine size={18} />{t("toolBottom")}</MenuItem>}
        <MenuItem id="place"><MousePointer2 size={18} />{t("toolPlace")}</MenuItem>
      </Menu>
    </Popover>
    {placing && !hidden && <ModalOverlay isOpen className="reader-tool-placement" onOpenChange={setPlacing}
      onClick={event => {
        event.stopPropagation();
        if (event.target !== event.currentTarget || !panel.current) return;
        place(event.clientX, event.clientY, panel.current.offsetWidth / 2, panel.current.offsetHeight / 2);
        setPlacing(false);
      }}>
      <Modal className="reader-placement-prompt">
        <Dialog aria-label={moveLabel}>
          <span>{t("toolPlace")}</span>
          <Button autoFocus onPress={() => setPlacing(false)}>{t("cancel")}</Button>
        </Dialog>
      </Modal>
    </ModalOverlay>}
  </div>;
}
