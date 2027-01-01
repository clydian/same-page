import { useMessages } from "../../i18n";
import { useInteractOutside } from "react-aria";
import { useId, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Lasso, Settings, ChevronDown, Eraser, Highlighter, CircleHelp, Pencil, Redo2, Type, Undo2, X } from "lucide-react";
import { Button, DialogTrigger, MenuItem, Menu, Popover, Switch } from "react-aria-components";
import { Dialog } from "../navigation/overlays";

import {
  type AnnotationLayerSummary,
} from "../../shared/annotations";
import type { AnnotationTool } from "../annotations/annotation-overlay";
import { isShapeTool, shapeIconPaths, shapeTools, type ShapeTool } from "../annotations/shape-tools";
import type { AnnotationEditor } from "../annotations/annotation-editor";
import "./reader-ux.css";
import { ReaderToolButton } from "./reader-tool-button";
import { LayerChoiceContent } from "./layer-choice";
import { groupReaderLayers } from "./reader-layer-groups";
import { StyleFields } from "../annotations/style-fields";
import { defaultToolStyle, type ToolStyle } from "../annotations/tool-style";
import { entryToolModes, type EntryToolMode } from "./use-editing-tool";

export function ReaderEditingControls({
  settingsSlot,
  dockEdge,
  isDisabled,
  localOnly = false,
  editor,
  layers,
  tool,
  entryToolMode,
  onEntryToolChange,
  allowFingerWriting,
  onFingerWritingChange,
  toolColor,
  toolStyle = defaultToolStyle(tool),
  onStyleChange = () => undefined,
  onColorChange,
  activeLayerId,
  onToolChange,
  onOpenShapePicker,
  onLayerChange,
  onOpenLayers,
}: {
  dockEdge?: "left" | "right" | "bottom";
  settingsSlot?: HTMLDivElement | null;
  isDisabled: boolean;
  localOnly?: boolean;
  editor: AnnotationEditor;
  layers: AnnotationLayerSummary[];
  tool: AnnotationTool;
  entryToolMode: EntryToolMode;
  onEntryToolChange(mode: EntryToolMode): void;
  allowFingerWriting: boolean;
  onFingerWritingChange(allowed: boolean): void;
  toolColor: string;
  toolStyle?: ToolStyle;
  onStyleChange?(style: ToolStyle): void;
  onColorChange(color: string): void;
  activeLayerId: string | null;
  onToolChange(tool: AnnotationTool): void;
  onOpenShapePicker?(): void;
  onLayerChange(layerId: string): void;
  onOpenLayers?(tab: "shared" | "personal"): void;
}) {
  const t = useMessages("reader");
  const inward = dockEdge === "left" ? "right" : dockEdge === "right" ? "left" : undefined;
  const panelAnchor = useRef<Element | null>(null);
  const panelBounds = useRef<Element | null>(null);
  const panelId = useId();
  const shapeButton = useRef<HTMLButtonElement>(null);
  const shapePanel = useRef<HTMLDivElement>(null);
  const shapeDescriptionId = useId();
  const permissionHelpId = useId();
  const { shared: sharedLayers, personal: personalLayers } = groupReaderLayers(layers);
  const hasReadOnlyLayers = sharedLayers.some(layer => !layer.canEdit);
  const panelPopover = useRef<HTMLDivElement>(null);
  const [panelSource, setPanelSource] = useState<AnnotationTool | "shapes" | "settings" | null>(null);
  const choosingShape = panelSource === "shapes";
  const showingSettings = panelSource === "settings";
  const togglePanel = (source: NonNullable<typeof panelSource>, anchor: Element) => {
    panelAnchor.current = anchor;
    // Let React Aria flip around the entire palette, keeping the grip accessible.
    panelBounds.current = anchor.closest(".annotation-dock") ?? anchor;
    setPanelSource(current => current === source ? null : source);
  };
  const closePanelOutside = (event: Event) => {
    if (panelAnchor.current && event.composedPath().includes(panelAnchor.current)) return;
    // A tap on the paper cancels a pending choice. Style panels, in contrast,
    // must pass the very first pointerdown through to the drawing tool.
    if (choosingShape && event.target instanceof Element && event.target.closest(".page-reader, .continuous-reader")) {
      event.stopPropagation();
    }
    setPanelSource(null);
  };
  useInteractOutside({ ref: choosingShape ? shapePanel : panelPopover, isDisabled: panelSource === null,
    onInteractOutsideStart: closePanelOutside, onInteractOutside: closePanelOutside });
  const [choosingLayer, setChoosingLayer] = useState(false);
  const shapeSelected = isShapeTool(tool);
  // Keep the canvas and preferences on the committed tool until a menu action.
  const highlightedTool = choosingShape && !shapeSelected ? null : tool;
  const toolHasStyle = highlightedTool !== null && highlightedTool !== "eraser" && highlightedTool !== "select";
  const canUndo = useSyncExternalStore(editor.subscribe, () => editor.canUndo(activeLayerId));
  const canRedo = useSyncExternalStore(editor.subscribe, () => editor.canRedo(activeLayerId));
  const toolNames = {
    select: t("select"), text: t("text"), ink: t("pen"), highlighter: t("highlighter"), eraser: t("eraser"),
    rectangle: t("rectangle"), ellipse: t("ellipse"), line: t("shapeLine"), slur: t("shapeSlur"),
    breath: t("shapeBreath"), arrow: t("shapeArrow"), crescendo: t("shapeCrescendo"), decrescendo: t("shapeDecrescendo"),
  };
  const selectedLayer = layers.find((layer) => layer.id === activeLayerId);
  const controlsDisabled = isDisabled || !selectedLayer?.canEdit;
  const audience = localOnly ? t("previewLocalOnly") : selectedLayer?.kind === "shared" ? t("sharedDriveVisible") : selectedLayer?.sharing ? t("personalDriveVisible") : t("personalOnly");
  const chooseLayer = (layerId: string) => {
    onLayerChange(layerId);
    setPanelSource(null);
    setChoosingLayer(false);
  };

  return (
    <section className="annotation-controls" data-no-native-selection aria-label={t("noteTools")}>
      <DialogTrigger isOpen={choosingLayer} onOpenChange={setChoosingLayer}>
        <Button
          isDisabled={isDisabled}
          className="reader-edit-layer-trigger"
          aria-label={t("currentEditingLayer", { layer: selectedLayer?.name ?? "", audience })}
        >
          <span className="reader-edit-layer-identity"><span>{selectedLayer?.name}</span><small>{audience}</small></span>
          <ChevronDown aria-hidden="true" size={14} />
        </Button>
        <Popover className="reader-edit-layer-popover layer-choice-panel" placement={inward ?? "top"} offset={12}>
          <Dialog aria-label={t("chooseEditingLayer")} aria-describedby={hasReadOnlyLayers ? permissionHelpId : undefined} data-no-native-selection>
            <div className="reader-target-heading"><h2>{t("chooseEditingLayer")}</h2><Button className="icon-button" aria-label={t("closeEditingLayer")} onPress={() => setChoosingLayer(false)}><X aria-hidden="true" size={18} /></Button></div>
            {hasReadOnlyLayers && <p id={permissionHelpId} className="annotation-layer-permission-help">{t("requestLayerPermission")}</p>}
            <p className="layer-choice-group-label">{t("sharedLayerAudience")}</p>
            <div className="annotation-layer-switcher" aria-label={t("editingLayer")}>
              {sharedLayers.map((layer) => (
                <LayerSlotButton
                  isDisabled={isDisabled}
                  key={layer.id}
                  layer={layer}
                  activeLayerId={activeLayerId}
                  onLayerChange={chooseLayer}
                />
              ))}
            </div>
            <p className="layer-choice-group-label">{t("personalLayerAudience")}</p>
            <div className="annotation-layer-switcher">
              {personalLayers.map(layer => <LayerSlotButton key={layer.id} isDisabled={isDisabled} layer={layer} activeLayerId={activeLayerId} onLayerChange={chooseLayer} />)}
            </div>
            <div className="reader-layer-shortcuts">
              <Button onPress={() => { setChoosingLayer(false); onOpenLayers?.("shared"); }}>{t("showReferenceNotes")}<span aria-hidden="true">→</span></Button>
              <Button onPress={() => { setChoosingLayer(false); onOpenLayers?.("personal"); }}>{t("managePersonalLayers")}<span aria-hidden="true">→</span></Button>
            </div>
          </Dialog>
        </Popover>
      </DialogTrigger>
      <div className="annotation-control-group annotation-drawing-tools" aria-label={t("tools")}>
        <div className="segmented-control" aria-label={t("noteTools")}>
          {(["select", "ink", "highlighter", "eraser", "text"] as const).map((entry) => (
            <ReaderToolButton placement="top"
              isDisabled={controlsDisabled}
              aria-label={toolNames[entry]}
              hint={entry === tool && toolHasStyle ? t("namedToolSettings", { tool: toolNames[entry] }) : undefined}
              aria-pressed={highlightedTool === entry}
              aria-haspopup={entry === tool && toolHasStyle ? "dialog" : undefined}
              aria-expanded={entry === tool && toolHasStyle ? panelSource === entry : undefined}
              aria-controls={panelSource === entry ? panelId : undefined}
              className={`annotation-tool-button${entry === "text" ? " annotation-tool-divider" : ""}`}
              key={entry}
              onPress={event => {
                if (entry === tool && toolHasStyle) togglePanel(entry, event.target);
                else { setPanelSource(null); onToolChange(entry); }
              }}
            >
              <AnnotationToolIcon tool={entry} />
              {highlightedTool === entry && <span className="annotation-tool-name" aria-hidden="true">{toolNames[entry]}</span>}
            </ReaderToolButton>
          ))}
          <DialogTrigger isOpen={choosingShape} onOpenChange={open => {
            if (open && shapeButton.current) {
              onOpenShapePicker?.();
              togglePanel("shapes", shapeButton.current);
            } else setPanelSource(null);
          }}>
            <ReaderToolButton ref={shapeButton} placement="top" isDisabled={controlsDisabled}
              className="annotation-tool-button annotation-tool-divider"
              aria-label={t("shapeTools")} aria-pressed={choosingShape || shapeSelected}
              aria-describedby={shapeSelected ? shapeDescriptionId : undefined}>
              <ShapeIcon shape={shapeSelected ? tool : undefined} />
              {shapeSelected && <span className="annotation-tool-name" id={shapeDescriptionId}>{toolNames[tool]}</span>}
            </ReaderToolButton>
            <Popover ref={shapePanel} isNonModal triggerRef={panelBounds} shouldCloseOnInteractOutside={element => !shapeButton.current?.contains(element)}
              className="annotation-style-popover annotation-shape-picker" placement={inward ?? "top end"} offset={12}>
              <Dialog aria-label={t("shapeTools")} data-no-native-selection>
                {({ close }) => <>
                  <Menu className="annotation-shape-menu" aria-label={t("shapeTools")} autoFocus="first" shouldCloseOnSelect={false}
                    selectionMode="single" disallowEmptySelection selectedKeys={shapeSelected ? [tool] : []}
                    onAction={key => {
                      const next = String(key);
                      if (!isShapeTool(next)) return;
                      if (next === tool) {
                        shapePanel.current?.querySelector<HTMLInputElement>('input[type="range"]')?.focus();
                        return;
                      }
                      onToolChange(next);
                      close();
                    }}>
                    {shapeTools.map(shape => <MenuItem className="annotation-shape-option" id={shape} key={shape} textValue={toolNames[shape]}>
                      <ShapeIcon shape={shape} /><span>{toolNames[shape]}</span>
                    </MenuItem>)}
                  </Menu>
                  {shapeSelected && <div className="annotation-shape-style">
                    <header className="reader-style-heading"><strong>{toolNames[tool]}</strong><span>{t("newNoteStyles")}</span></header>
                    <div style={{ color: selectedLayer?.kind === "shared" ? selectedLayer.displayColor : toolColor }}>
                      <StyleFields tool={tool} value={toolStyle} onChange={onStyleChange} />
                    </div>
                  </div>}
                </>}
              </Dialog>
            </Popover>
          </DialogTrigger>
        </div>
        {selectedLayer?.kind === "personal" && <label className="annotation-toolbar-color"><span style={{ background: toolHasStyle ? toolColor : "#e5e7e5" }} /><input type="color" aria-label={t("toolColor")} title={toolHasStyle ? t("toolColor") : t("colorUnavailableForTool")} disabled={isDisabled || !selectedLayer.canEdit || !toolHasStyle} value={toolHasStyle ? toolColor : "#e5e7e5"} onChange={event => onColorChange(event.target.value)} /></label>}
      </div>
      <div className="annotation-control-group annotation-history-controls" aria-label={t("history")}>
        <ReaderToolButton placement="top"
          isDisabled={isDisabled || !selectedLayer?.canEdit || !canUndo}
          aria-label={t("undo")}
          className="annotation-tool-button"
          onPress={() => activeLayerId ? void editor.undo(activeLayerId) : undefined}
        >
          <Undo2 aria-hidden="true" size={20} />
        </ReaderToolButton>
        <ReaderToolButton placement="top"
          isDisabled={isDisabled || !selectedLayer?.canEdit || !canRedo}
          aria-label={t("redo")}
          className="annotation-tool-button"
          onPress={() => activeLayerId ? void editor.redo(activeLayerId) : undefined}
        >
          <Redo2 aria-hidden="true" size={20} />
        </ReaderToolButton>
      </div>
      {settingsSlot && createPortal(
        <ReaderToolButton
          className="reader-icon-button annotation-settings-trigger"
          aria-label={t("annotationSettings")}
          aria-haspopup="dialog"
          aria-expanded={showingSettings}
          aria-controls={showingSettings ? panelId : undefined}
          isDisabled={controlsDisabled}
          onPress={event => togglePanel("settings", event.target)}
        ><Settings size={21} aria-hidden="true" /></ReaderToolButton>,
        settingsSlot,
      )}
      <Popover
        className={showingSettings ? "annotation-style-popover annotation-settings-popover" : "annotation-style-popover"}
        ref={panelPopover}
        isNonModal
        triggerRef={panelBounds}
        isOpen={!controlsDisabled && (showingSettings || (toolHasStyle && panelSource === tool))}
        shouldCloseOnInteractOutside={element => !panelAnchor.current?.contains(element)}
        onOpenChange={open => { if (!open) setPanelSource(null); }}
        placement={showingSettings ? "bottom end" : inward ?? "top"}
        offset={12}
      >
        <Dialog id={panelId} aria-label={t(showingSettings ? "annotationSettings" : "toolSettings")} data-no-native-selection>
          {showingSettings ? <AnnotationSettings
            entryToolMode={entryToolMode} onEntryToolChange={onEntryToolChange}
            allowFingerWriting={allowFingerWriting} onFingerWritingChange={onFingerWritingChange}
          /> : <>
            <header className="reader-style-heading"><strong>{t("namedToolSettings", { tool: toolNames[tool] })}</strong><span>{t("newNoteStyles")}</span></header>
            <div style={{ color: selectedLayer?.kind === "shared" ? selectedLayer.displayColor : toolColor }}>
              <StyleFields tool={tool} value={toolStyle} onChange={onStyleChange} />
            </div>
          </>}
        </Dialog>
      </Popover>
    </section>
  );
}

function AnnotationSettings({ entryToolMode, onEntryToolChange, allowFingerWriting, onFingerWritingChange }: {
  entryToolMode: EntryToolMode;
  onEntryToolChange(mode: EntryToolMode): void;
  allowFingerWriting: boolean;
  onFingerWritingChange(allowed: boolean): void;
}) {
  const t = useMessages("reader");
  const entryId = useId();
  const fingerId = useId();
  const entryHelpId = useId();
  const fingerHelpId = useId();
  const [entryHelpOpen, setEntryHelpOpen] = useState(false);
  const [fingerHelpOpen, setFingerHelpOpen] = useState(false);
  const entryNames = { text: t("entryToolText"), ink: t("pen"), highlighter: t("highlighter"), last: t("entryToolLastUsed") };
  return <>
    <h2>{t("annotationSettings")}</h2>
    <div className="annotation-settings-row">
      <label htmlFor={entryId}>{t("entryTool")}</label>
      <SettingsHelpButton label={t("entryToolHelpLabel")} controls={entryHelpId} open={entryHelpOpen} onToggle={() => setEntryHelpOpen(open => !open)} />
      <select id={entryId} value={entryToolMode} onChange={event => {
        const mode = entryToolModes.find(mode => mode === event.currentTarget.value);
        if (mode) onEntryToolChange(mode);
      }}>
        {entryToolModes.map(mode => <option key={mode} value={mode}>{entryNames[mode]}</option>)}
      </select>
    </div>
    <p id={entryHelpId} hidden={!entryHelpOpen}>{t("entryToolHelp")}</p>
    <div className="annotation-settings-row">
      <label htmlFor={fingerId}>{t("allowFingerWriting")}</label>
      <SettingsHelpButton label={t("fingerWritingHelpLabel")} controls={fingerHelpId} open={fingerHelpOpen} onToggle={() => setFingerHelpOpen(open => !open)} />
      <Switch id={fingerId} className="annotation-finger-switch" isSelected={allowFingerWriting} onChange={onFingerWritingChange}>
        <span className="annotation-finger-switch-track" aria-hidden="true" />
      </Switch>
    </div>
    <p id={fingerHelpId} hidden={!fingerHelpOpen}>{t("fingerWritingHelp")}</p>
  </>;
}

function SettingsHelpButton({ label, controls, open, onToggle }: {
  label: string; controls: string; open: boolean; onToggle(): void;
}) {
  return <Button className="annotation-settings-help" aria-label={label} aria-expanded={open} aria-controls={controls} onPress={onToggle}>
    <CircleHelp size={16} aria-hidden="true" />
  </Button>;
}

function LayerSlotButton({
  isDisabled,
  layer,
  activeLayerId,
  onLayerChange,
}: {
  isDisabled: boolean;
  layer: AnnotationLayerSummary;
  activeLayerId: string | null;
  onLayerChange(layerId: string): void;
}) {
  const t = useMessages("reader");
  const label = layer?.name ?? "";
  const button = (
    <Button
      isDisabled={isDisabled || !layer?.canEdit}
      aria-label={layer?.canEdit ? label : t("readOnlyLayerLabel", { label })}
      aria-pressed={layer?.id === activeLayerId}
      className="annotation-layer-slot layer-choice-row"
      data-read-only={!layer?.canEdit || undefined}
      onPress={() => {
        if (layer?.canEdit) onLayerChange(layer.id);
      }}
    >
      <LayerChoiceContent layer={layer} />
    </Button>
  );
  return button;
}

const toolIcons = { select: Lasso, text: Type, ink: Pencil, highlighter: Highlighter, eraser: Eraser };

function AnnotationToolIcon({ tool }: { tool: Exclude<AnnotationTool, ShapeTool> }) {
  const Icon = toolIcons[tool];
  return <Icon aria-hidden="true" size={20} />;
}

function ShapeIcon({ shape }: { shape?: ShapeTool }) {
  return <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    {shape ? <path d={shapeIconPaths[shape]} /> : <><rect x="2" y="3" width="11" height="9" rx="1" /><path d="M22 10L6 16L22 21" /></>}
  </svg>;
}
