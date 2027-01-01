import { useMessages } from "../../i18n";
import { ArrowLeft, Baseline, Layers, TextCursorInput, Trash2, Undo2, Redo2 } from "lucide-react";
import { type RefObject, useLayoutEffect, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import type { AnnotationEditor } from "./annotation-editor";
import { Button, Header, MenuItem, MenuSection, MenuTrigger, Popover } from "react-aria-components";
import { Menu } from "../navigation/overlays";
import { useNetworkStatus } from "../platform/use-network-status";
import type { AnnotationLayerSummary, AnnotationPayload } from "../../shared/annotations";
import { isTextTarget, type SelectedObjectAdjustment } from "./selected-object-adjustment";
import type { ObjectTarget } from "./object-movement";
import { LayerChoiceContent } from "../reader/layer-choice";
import { StyleFields, TextSizeField } from "./style-fields";
import { defaultToolStyle, type ToolStyle } from "./tool-style";

export function ObjectProperties({ pageRef, payload, personal, adjustment, disabled = false, editor, layerId, layers, onMoved, onEditText }: {
  pageRef: RefObject<HTMLDivElement | null>;
  payload: AnnotationPayload; personal: boolean; adjustment: SelectedObjectAdjustment; disabled?: boolean;
  editor: AnnotationEditor; layerId: string; layers: AnnotationLayerSummary[];
  onMoved(name: string): void;
  onEditText(): void;
}) {
  const t = useMessages("reader");
  const online = useNetworkStatus();
  const [moving, setMoving] = useState(false);
  const [moveFailed, setMoveFailed] = useState(false);
  const permissionHelpId = useId();
  const destinations = layers.filter(layer => layer.id !== layerId && (layer.canEdit || layer.kind === "shared"));
  const hasReadOnlyLayers = destinations.some(layer => !layer.canEdit);
  const move = async (destination: string) => {
    if (moving || disabled || !destinations.some(layer => layer.id === destination && layer.canEdit)) return;
    setMoving(true); setMoveFailed(false);
    try {
      if (!await adjustment.moveToLayer(destination)) { setMoveFailed(true); return; }
      onMoved(layers.find(layer => layer.id === destination)!.name);
    } finally { setMoving(false); }
  };
  disabled ||= moving;
  const { preview } = useSyncExternalStore(adjustment.subscribe, adjustment.getSnapshot);
  const changeHistory = async (direction: "undo" | "redo") => {
    if (await adjustment.commit()) await editor[direction](layerId);
  };
  const canUndo = useSyncExternalStore(editor.subscribe, () => editor.canUndo(layerId));
  const canRedo = useSyncExternalStore(editor.subscribe, () => editor.canRedo(layerId));
  const tool = payload.kind === "ink" ? payload.brush === "highlighter" ? "highlighter" : "ink" : payload.kind === "shape" ? payload.shape : "text";
  const barRef = usePropertyBar(pageRef, payload);
  useEffect(() => {
    const commitOutside = (event: PointerEvent) => {
      const bar = barRef.current;
      if (!bar || bar.contains(event.target as Node)) return;
      // Selection changes on pointerdown, before the browser's usual blur.
      // Flush focused inputs while their property session is still mounted.
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && bar.contains(focused)) focused.blur();
      void adjustment.commit("properties");
    };
    document.addEventListener("pointerdown", commitOutside, true);
    return () => document.removeEventListener("pointerdown", commitOutside, true);
  }, [adjustment, barRef]);
  const styled = (value: AnnotationPayload, style: ToolStyle): AnnotationPayload => ({
    ...value,
    ...(value.kind === "text" ? { fontScale: style.fontScale, textAlign: style.textAlign } : { strokeWidth: style.strokeWidth }),
    ...(value.kind === "ink" ? { nib: style.nib, opacity: style.opacity, pressureMode: style.pressureMode } : {}),
  });
  const label = { text: t("textNote"), ink: t("inkNote"), highlighter: t("highlighterNote"), rectangle: t("rectangularNotes"), ellipse: t("ovalNotes") }[tool];
  return <aside ref={barRef} className="annotation-object-properties" data-kind={tool} aria-label={t("selectedNoteProperties")}>
    <header>
      <button type="button" className="annotation-property-back" aria-label={t("returnToNoteTakingTools")} disabled={disabled} onClick={() => adjustment.select(null)}><ArrowLeft size={17} aria-hidden="true" /><span>{t("backToTools")}</span></button>
      <span className="annotation-object-caption">{t("selectedNoteKind", { label })}</span>
      <div className="annotation-property-history">
        <button type="button" aria-label={t("undoSelectedLayerModifications")} disabled={disabled || (!canUndo && !preview)} onClick={() => void changeHistory("undo")}><Undo2 size={18} aria-hidden="true" /></button>
        <button type="button" aria-label={t("redoSelectedLayerChanges")} disabled={disabled || !canRedo || !!preview} onClick={() => void changeHistory("redo")}><Redo2 size={18} aria-hidden="true" /></button>
      </div>
    </header>
    <fieldset className="annotation-object-controls" disabled={disabled}>
      <div className="annotation-object-style">
        <StyleFields tool={tool} value={{ ...defaultToolStyle(tool), ...payload }} preview={false}
          onChange={style => adjustment.change("properties", value => styled(value, style))} onCommit={style => { adjustment.change("properties", value => styled(value, style)); void adjustment.commit("properties"); }} />
      </div>
      {personal && <label className="annotation-note-color" title={t("noteColor")}><span style={{ background: payload.color ?? "#dc2626" }} /><input aria-label={t("selectedNoteColor")} type="color" value={payload.color ?? "#dc2626"}
        onChange={event => adjustment.change("properties", value => ({ ...value, color: event.target.value }))} onBlur={() => { void adjustment.commit("properties"); }} /></label>}
      <div className="annotation-object-actions">
        {payload.kind === "text" && <button type="button" aria-label={t("editText")} onClick={onEditText}><TextCursorInput size={18} aria-hidden="true" /><span>{t("editText")}</span></button>}
        {destinations.length > 0 && <MenuTrigger>
          <Button aria-label={t("moveNoteToLayer")} aria-description={!online ? t("moveNoteNeedsConnection") : undefined} isDisabled={disabled || !online}><Layers size={18} aria-hidden="true" /><span>{t("moveNoteToLayer")}</span></Button>
          <Popover className="annotation-move-popover layer-choice-panel" placement="top end">
            {hasReadOnlyLayers && <p id={permissionHelpId} className="annotation-layer-permission-help">{t("requestLayerPermission")}</p>}
            <Menu aria-label={t("moveNoteToLayer")} aria-describedby={hasReadOnlyLayers ? permissionHelpId : undefined} onAction={key => void move(String(key))}>
              {(["shared", "personal"] as const).filter(kind => destinations.some(layer => layer.kind === kind)).map(kind => <MenuSection key={kind}>
                <Header className="layer-choice-group-label">{t(kind === "shared" ? "sharedLayerAudience" : "personalLayerAudience")}</Header>
                {destinations.filter(layer => layer.kind === kind).map(layer => <MenuItem key={layer.id} id={layer.id} className="layer-choice-row" textValue={layer.canEdit ? layer.name : t("readOnlyLayerLabel", { label: layer.name })} isDisabled={!layer.canEdit}>
                  <LayerChoiceContent layer={layer} />
                </MenuItem>)}
              </MenuSection>)}
            </Menu>
          </Popover>
        </MenuTrigger>}
        <button type="button" className="annotation-property-delete" aria-label={t("deleteNote")} onClick={() => adjustment.remove()}><Trash2 size={17} aria-hidden="true" /></button>
      </div>
    </fieldset>
    {(moveFailed || moving) && <p className="annotation-move-status" role="status">{t(moving ? "movingNote" : "moveNoteFailed")}</p>}
  </aside>;
}

export function GroupProperties({ pageRef, selection, editor, adjustment, disabled, alignBaselines }: {
  pageRef: RefObject<HTMLDivElement | null>; selection: ObjectTarget[]; editor: AnnotationEditor; adjustment: SelectedObjectAdjustment;
  disabled: boolean; alignBaselines(): void;
}) {
  const t = useMessages("reader");
  const barRef = usePropertyBar(pageRef, selection);
  const layerId = selection[0].layerId;
  const canUndo = useSyncExternalStore(editor.subscribe, () => editor.canUndo(layerId));
  const canRedo = useSyncExternalStore(editor.subscribe, () => editor.canRedo(layerId));
  const text = selection.every(isTextTarget)
    ? [...selection].sort((a, b) => a.payload.x - b.payload.x || a.id.localeCompare(b.id)) : null;
  const baseSize = text?.[0].payload.fontScale;
  const uniformSize = text?.every(note => note.payload.fontScale === baseSize) ? baseSize : null;
  return <aside ref={barRef} className="annotation-object-properties annotation-group-properties" aria-label={t("selectedNotesCount", { count: selection.length })}>
    <button type="button" className="annotation-property-back" aria-label={t("returnToNoteTakingTools")} onClick={() => adjustment.select(null)}><ArrowLeft size={17} aria-hidden="true" /></button>
    {text ? <fieldset className="annotation-object-controls" disabled={disabled}>
      <TextSizeField value={uniformSize ?? null} mixedBase={baseSize} onCommit={fontScale => adjustment.changeTextGroup(({ payload }) => ({ ...payload, fontScale }))} />
      <button type="button" aria-label={t("alignTextBaselines")} title={t("alignTextBaselines")} onClick={alignBaselines}><Baseline size={19} aria-hidden="true" /></button>
    </fieldset> : <span className="annotation-object-caption">{t("selectedNotesCount", { count: selection.length })}</span>}
    <div className="annotation-property-history">
      <button type="button" aria-label={t("undoSelectedLayerModifications")} disabled={disabled || !canUndo} onClick={() => void editor.undo(layerId)}><Undo2 size={18} aria-hidden="true" /></button>
      <button type="button" aria-label={t("redoSelectedLayerChanges")} disabled={disabled || !canRedo} onClick={() => void editor.redo(layerId)}><Redo2 size={18} aria-hidden="true" /></button>
    </div>
  </aside>;
}

function usePropertyBar(pageRef: RefObject<HTMLDivElement | null>, selection: AnnotationPayload | ObjectTarget[]) {
  const barRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const bar = barRef.current;
    const page = pageRef.current;
    const dock = bar?.closest<HTMLElement>(".annotation-dock");
    const bounds = dock?.parentElement;
    if (!dock || !page || !bounds || dock.hasAttribute("data-positioned")) return;
    const place = () => {
      const target = page.querySelector(Array.isArray(selection)
        ? ".annotation-group-handle"
        : "[data-ink-selection], [data-annotation-id][data-selected]")?.getBoundingClientRect();
      if (!target || dock.hasAttribute("data-positioned")) return;
      const area = bounds.getBoundingClientRect();
      // The dock spans the viewport. Project only its visible controls to each edge.
      const current = dock.getBoundingClientRect();
      const tools = Array.from(dock.querySelectorAll(".reader-tool-grip, .annotation-object-properties, .annotation-controls"),
        tool => tool.getBoundingClientRect());
      const overlap = (dy: number) => tools.reduce((sum, rect) => {
        const width = Math.min(rect.right, target.right) - Math.max(rect.left, target.left);
        const height = Math.min(rect.bottom + dy, target.bottom + 8) - Math.max(rect.top + dy, target.top - 8);
        return sum + Math.max(0, width) * Math.max(0, height);
      }, 0);
      dock.toggleAttribute("data-above", overlap(area.top - current.top) < overlap(area.bottom - current.bottom));
    };
    const observer = new ResizeObserver(place);
    observer.observe(bounds);
    observer.observe(dock);
    observer.observe(page);
    window.addEventListener("scroll", place, true);
    place();
    return () => {
      dock.removeAttribute("data-above");
      observer.disconnect();
      window.removeEventListener("scroll", place, true);
    };
  }, [pageRef, selection]);
  return barRef;
}
