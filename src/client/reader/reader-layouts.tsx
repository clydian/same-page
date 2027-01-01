import { flushSync } from "react-dom";
import { useMessages } from "../../i18n";
import { AnnotationPages, AnnotationPagesContext } from "../annotations/annotation-pages";
import { usePdfPageAspectRatio } from "./use-pdf-page-geometry";
import { FIT_ZOOM_TOLERANCE } from "./reader-zoom";
import { useElementSize } from "./use-element-size";
import { useReturnViewport } from "../navigation/use-return-viewport";
import { useContinuousReaderLayout } from "./use-continuous-reader-layout";
import {
  type CSSProperties,
  type TransitionEvent as ReactTransitionEvent,
  lazy,
  type RefObject,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
  useRef,
  useState,
} from "react";
import { Button, DialogTrigger, Modal, ModalOverlay } from "react-aria-components";
import { ChevronDown, X } from "lucide-react";
import { Dialog } from "../navigation/overlays";
import { ReaderPageGrid } from "./reader-page-grid";

import type { AnnotationLayerSummary } from "../../shared/annotations";
import type {
  AnnotationOverlayInteraction,
  AnnotationInteractionHandle,
  AnnotationTool,
} from "../annotations/annotation-overlay";
import type { LocalAnnotationRecord } from "../platform/local-database";
import type { AnnotationEditor } from "../annotations/annotation-editor";
import type { PDFDocumentProxy } from "./pdf-document";
import { PdfPageCanvas, type PdfPageRenderLease } from "./pdf-page";
import { calculateFittedPageWidth } from "./reader-dimensions";
import { PAGE_TURN_SETTLE_MS, type PagedReader, type PagedReaderItem } from "./use-paged-reader";
import { useReaderGestures } from "./use-reader-gestures";

const AnnotationOverlay = lazy(() =>
  import("../annotations/annotation-overlay").then((module) => ({
    default: module.AnnotationOverlay,
  })),
);

import type { ToolStyle } from "../annotations/tool-style";

export interface AnnotationPageProps {
  propertySlot?: HTMLDivElement | null;
  layers: AnnotationLayerSummary[];
  annotations: LocalAnnotationRecord[];
  playingBox?: import('../playback/pdf-geometry').MeasureBox | null;
  seekPdf?(page: number, x: number, y: number): void;
  editing: boolean;
  onPencilStart?(): void;
  tool: AnnotationTool;
  allowFingerWriting?: boolean;
  onFingerWritingBlocked?(): void;
  toolColor?: string;
  toolStyle?: ToolStyle;
  onTextStyleChange?(style: Pick<ToolStyle, "fontScale" | "textAlign">): void;
  activeLayerId: string | null;
  onInteractionChange(interaction: AnnotationOverlayInteraction): void;
  editor: AnnotationEditor | null;
}

interface ReaderLayoutProps {
  viewportName?: string;
  document: PDFDocumentProxy;
  currentPage: number;
  zoom: number;
  fitRequest?: number;
  navigationRequest?: number;
  onZoomChange(value: number): void;
  onPageChange(page: number): void;
  onToggleChrome(): void;
  onDismiss?(): void;
  annotationProps: AnnotationPageProps;
}

export function PageLayout({
  document,
  currentPage,
  zoom,
  fitRequest = 0,
  onZoomChange,
  onToggleChrome,
  onDismiss,
  annotationProps,
  pager,
}: Omit<ReaderLayoutProps, "onPageChange"> & { pager: PagedReader }) {
  const t = useMessages("reader");
  const containerRef = useRef<HTMLDivElement>(null);
  const noteInteraction = useRef<AnnotationInteractionHandle>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const previewBoundaryRef = useRef<HTMLDivElement>(null);
  const size = useElementSize(containerRef);
  const position = useViewportPosition(containerRef, zoom > 1 && pager.phase !== "idle");
  useReturnViewport(containerRef, "page", size.width > 0);
  const pageRatio = usePdfPageAspectRatio(document, currentPage);
  const fitWidth = calculateFittedPageWidth(
    size.width,
    size.height,
    pageRatio,
  );
  const renderedWidth = Math.max(1, fitWidth * zoom);
  const renderedHeight = renderedWidth / pageRatio;
  const gestureExtent = Math.max(1, size.width);
  const showPageWindow = !annotationProps.editing || pager.phase !== "idle";
  const pageItems: PagedReaderItem[] = showPageWindow
    ? pager.items
    : [{ page: currentPage, position: 0 }];
  // During a handoff the outgoing page can still be visible on the opposite
  // side from the requested target. Position both neighbors independently.
  const previous = pageItems.find(item => item.position === -1);
  const next = pageItems.find(item => item.position === 1);
  const previousRatio = usePdfPageAspectRatio(document, previous?.page ?? currentPage);
  const nextRatio = usePdfPageAspectRatio(document, next?.page ?? currentPage);
  const visibleWidth = Math.min(gestureExtent, renderedWidth);
  const previousWidth = previous ? calculateFittedPageWidth(size.width, size.height, previousRatio) : visibleWidth;
  const nextWidth = next ? calculateFittedPageWidth(size.width, size.height, nextRatio) : visibleWidth;
  const equalWidths = previousWidth === visibleWidth && nextWidth === visibleWidth;
  const fittedSheets = zoom === 1 && equalWidths && pageItems.length > 1 && visibleWidth >= 2;
  const moving = pager.progress !== 0 || pager.phase === "settling";
  const equalHeights = previousRatio === pageRatio && nextRatio === pageRatio;
  // Keep preloaded sheets clear of fractional clip edges at rest. Only
  // overlap moving, matching papers: a taller neighbor would peek out
  // above and below a short page. Use the same spacing for travel.
  const fittedSpacing = !moving ? Math.ceil(visibleWidth) + 1
    : equalHeights ? Math.floor(visibleWidth) - 1 : visibleWidth;
  const leftDistance = fittedSheets ? fittedSpacing : (visibleWidth + previousWidth) / 2;
  const rightDistance = fittedSheets ? fittedSpacing : (visibleWidth + nextWidth) / 2;
  const distance = pager.progress < 0 ? rightDistance : leftDistance;
  const offset = pager.phase === "settling" ? pager.progress * distance
    : Math.max(-rightDistance, Math.min(leftDistance, pager.progress * gestureExtent));
  const mixedWidths = pager.phase !== "idle" && !equalWidths;
  const margin = (visibleWidth - distance) * Math.abs(offset) / distance;
  // A long drag may already have centered the destination. No CSS
  // transitionend will fire in that case, so finish through the same gate.
  const lastOffset = useRef(0);
  const { phase, finishTransition } = pager;
  useLayoutEffect(() => {
    const alreadyCentered = offset !== 0 && lastOffset.current === offset;
    lastOffset.current = offset;
    if (phase === "settling" && alreadyCentered) finishTransition();
  }, [offset, phase, finishTransition]);
  const previousPage = useRef(currentPage);
  useLayoutEffect(() => {
    if (previousPage.current === currentPage) return;
    previousPage.current = currentPage;
    if (containerRef.current) { containerRef.current.scrollLeft = 0; containerRef.current.scrollTop = 0; }
  }, [currentPage]);
  const requestPage = pager.request;
  const gestureHandlers = useReaderGestures({
    containerRef,
    contentRef,
    previewBoundaryRef,
    twoFingerOnly: annotationProps.editing,
    onNavigationStart: () => noteInteraction.current?.interrupt(),
    isObjectGestureActive: () => noteInteraction.current?.ownsObjectGesture() ?? false,
    zoom,
    onZoomChange,
    onTap: point => {
      const bounds = annotationProps.seekPdf && containerRef.current?.querySelector('[data-page-turn-current] .annotated-pdf-page')?.getBoundingClientRect();
      if (bounds) annotationProps.seekPdf?.(currentPage, (point.x - bounds.left) / bounds.width, (point.y - bounds.top) / bounds.height);
      else onToggleChrome();
    },
    onDismiss,
    onEdgeTap: !annotationProps.editing && zoom <= 1 + FIT_ZOOM_TOLERANCE ? requestPage : undefined,
    tapEnabled: pager.phase === "idle",
    tapScope: document,
    tapRevision: `${currentPage}:${fitRequest}:${size.width}:${size.height}`,
    // The pager may commit the previous page while the next drag owns this contact.
    gestureRevision: `${fitRequest}:${size.width}:${size.height}`,

    pageTurn: pager.gesture,
    pageTurnExtent: gestureExtent,
    pageTurnProgress: committed => {
      samplePageTurnAnimations(trackRef.current);
      // Rebase the actual painted offset in viewport units, even when
      // the fitted paper has already reached the center before release.
      const viewport = containerRef.current;
      const target = trackRef.current?.querySelector<HTMLElement>(
        "[data-page-turn-target] .annotated-pdf-page",
      );
      if (committed && viewport && target && pager.targetPage !== null) {
        const paper = target.getBoundingClientRect();
        // Anchor the incoming page only. The outgoing page may shrink
        // back to fit, so its adjoining edge must follow the new layout.
        const bounds = viewport.getBoundingClientRect();
        const centeredLeft = bounds.left + (viewport.clientWidth - paper.width) / 2;
        return (paper.left - centeredLeft) / gestureExtent - Math.sign(pager.targetPage - pager.anchorPage);
      }
      const track = trackRef.current;
      return track ? new DOMMatrixReadOnly(getComputedStyle(track).transform).m41 / gestureExtent : pager.progress;
    },

  });

  return (
    <section className="page-reader" aria-label={t("pagedReading")}>
      {pager.failedPage !== null && <aside className="reader-page-failure" role="alert">
        {t("pageTurnFailed", { failedPage: pager.failedPage })}
        <Button onPress={pager.retryPage}>{t("retryPageTurning")}</Button>
      </aside>}
      <div
        className="page-reader__viewport"
        data-no-native-selection
        data-zoom={zoom}
        data-editing={annotationProps.editing || undefined}
        ref={containerRef}
        {...gestureHandlers}
      >
        <div
          className="page-reader__canvas-stage"
          data-underfit={zoom < 1 || undefined}
          style={{
            width: Math.max(size.width, renderedWidth),
            height: Math.max(size.height, renderedHeight),
          }}
        >
          <div
            className="page-reader__pager-window"
            ref={previewBoundaryRef}
            data-fitted-sheets={fittedSheets || undefined}
            data-mixed-widths={mixedWidths || undefined}
            data-turn-settling={pager.phase === "settling" || undefined}
            style={{
              width: renderedWidth,
              height: renderedHeight,
              "--page-turn-duration": `${PAGE_TURN_SETTLE_MS}ms`,
              clipPath: mixedWidths
                ? `inset(-100vh ${renderedWidth - visibleWidth - position.x + margin}px -100vh ${position.x + margin}px)`
                : undefined,
            } as CSSProperties}
          >
            <div
              className="page-reader__pager-track"
              ref={trackRef}
              {...pageTurnPresentation(pager, offset)}
            >
              {pageItems.map((item) => (
                <div
                  aria-hidden={item.position === 0 ? undefined : true}
                  inert={item.position !== 0}
                  className="page-reader__sheet"
                  data-page-number={item.page}
                  data-page-turn-current={item.position === 0 || undefined}
                  data-page-turn-target={item.page === pager.targetPage || undefined}
                  key={pager.renderKey(item.page)}
                  style={item.position === 0 ? undefined : {
                    width: size.width, height: size.height,
                    left: position.x - Math.max(0, (size.width - renderedWidth) / 2)
                      + (item.position < 0 ? -leftDistance : rightDistance),
                    right: "auto",
                    top: position.y - Math.max(0, (size.height - renderedHeight) / 2),
                    visibility: zoom > 1 && pager.phase === "idle" ? "hidden" : undefined,
                  }}
                >
                  <div
                    className="page-reader__content page-reader__paper"
                    ref={item.position === 0 ? contentRef : undefined}
                  >
                    <AnnotatedPdfPage
                      document={document}
                      pageNumber={item.page}
                      width={item.position === 0 ? renderedWidth : item.position < 0 ? previousWidth : nextWidth}
                      aspectRatio={item.position === 0 ? pageRatio : item.position < 0 ? previousRatio : nextRatio}
                      annotationProps={{ ...annotationProps, editing: item.position === 0 && annotationProps.editing, onPencilStart: item.position === 0 && pager.phase === "idle" ? annotationProps.onPencilStart : undefined }}
                      interactionRef={annotationProps.editing && item.position === 0 ? noteInteraction : undefined}
                      onPageRenderStart={pager.beginPageRender}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
      {!annotationProps.editing ? (
        <>
          <Button
            className="visually-hidden page-turn-control page-turn-control--previous"
            aria-label={t("previousPage")}
            isDisabled={currentPage <= 1}
            onPress={() => requestPage("previous")}
          >
            {t("previousPage")}
          </Button>
          <Button
            className="visually-hidden page-turn-control page-turn-control--next"
            aria-label={t("nextPage")}
            isDisabled={currentPage >= document.numPages}
            onPress={() => requestPage("next")}
          >
            {t("nextPage")}
          </Button>
        </>
      ) : null}
    </section>
  );
}

export function ContinuousLayout({
  viewportName,
  document,
  currentPage,
  zoom,
  fitRequest = 0,
  navigationRequest = 0,
  onZoomChange,
  onPageChange,
  onToggleChrome,
  annotationProps,
}: Omit<ReaderLayoutProps, "onDismiss">) {
  const t = useMessages("reader");
  const pages = useMemo(() => new AnnotationPages(annotationProps.editor), [annotationProps.editor]);
  const pageSession = useSyncExternalStore(pages.subscribe, pages.getSnapshot);
  useEffect(() => pages.connect(), [pages]);
  useLayoutEffect(() => {
    if (annotationProps.editing && pages.getSnapshot().activePage === null) pages.activate(currentPage);
  }, [annotationProps.editing, currentPage, pages]);
  const onInteractionChange = annotationProps.onInteractionChange;
  useEffect(() => onInteractionChange(pageSession.interaction), [onInteractionChange, pageSession.interaction]);
  useEffect(() => () => onInteractionChange("idle"), [onInteractionChange]);
  const { scrollRef, contentRef, onScroll, geometryGestures, width, height, items, size } = useContinuousReaderLayout({
    document, currentPage, zoom, fitRequest, navigationRequest, viewportName,
    editing: annotationProps.editing,
    pinnedPages: annotationProps.editing ? pageSession.pinnedPages : [],
    onZoomChange, onPageChange,
    beforePageChange: annotationProps.editing ? () => annotationProps.editor!.prepareNavigation() : undefined,
    canCompletePage: annotationProps.editing ? annotationProps.editor?.canNavigate : undefined,
  });
  const gestureHandlers = useReaderGestures({
    containerRef: scrollRef,
    contentRef: contentRef,
    twoFingerOnly: annotationProps.editing,
    onNavigationStart: pages.interrupt,
    isObjectGestureActive: pages.ownsObjectGesture,
    zoom, onZoomChange, onTap: onToggleChrome,
    tapScope: document,
    tapRevision: `${currentPage}:${fitRequest}:${navigationRequest}:${size.width}:${size.height}`,
    gestureRevision: `${fitRequest}:${navigationRequest}:${size.width}:${size.height}`,
    ...geometryGestures,
  });

  return (
    <AnnotationPagesContext.Provider value={annotationProps.editing ? pages : null}>
    <section
      className="continuous-reader"
      data-no-native-selection
      data-current-page={currentPage}
      tabIndex={0}
      data-underfit={zoom < 1 || undefined}
      data-zoom={zoom}
      data-editing={annotationProps.editing || undefined}
      ref={scrollRef}
      {...gestureHandlers}
      onScroll={onScroll}
      aria-label={annotationProps.editing ? t("continuousEditing") : t("continuousReading")}
    >
      <div
        className="continuous-reader__inner"
        ref={contentRef}
        style={{
          width: width,
          height,
        }}
      >
        {items.map((item) => {
          const page = item.index + 1;
          return <div
            className="continuous-reader__page"
            key={item.index}
            data-index={item.index}
            style={{ transform: `translateY(${item.start}px)` }}
          >
            <AnnotatedPdfPage
              document={document}
              pageNumber={page}
              width={item.width}
              priority={item.priority}
              maxPixels={item.maxPixels}
              mode="continuous"
              aspectRatio={item.aspectRatio}
              annotationProps={annotationProps}
            />
          </div>;
        })}
      </div>
    </section>
    </AnnotationPagesContext.Provider>
  );
}

// Only paged reading uses a horizontal transition.
function pageTurnPresentation(pager: PagedReader, offset: number) {
  return {
    "data-page-turn-phase": pager.phase,
    "data-page-turn-progress": pager.progress,
    style: { transform: `translate3d(${offset}px, 0, 0)` },
    onTransitionEnd: (event: ReactTransitionEvent<HTMLDivElement>) => {
      if (event.target === event.currentTarget && event.propertyName === "transform") pager.finishTransition();
    },
  };
}

function samplePageTurnAnimations(track: HTMLElement | null) {
  // Pointer tasks can arrive between animation ticks. Sample at the input
  // time rather than rebasing to the preceding main-thread frame while
  // the compositor has already advanced the transition.
  const timelineTime = window.document.timeline?.currentTime;
  if (typeof timelineTime === "number") {
    const elapsed = Math.max(0, performance.now() - timelineTime);
    for (const animation of track?.getAnimations?.({ subtree: true }) ?? []) {
      if (animation instanceof CSSTransition && animation.transitionProperty === "transform" && typeof animation.currentTime === "number") {
        animation.currentTime += elapsed;
      }
    }
  }
}

// A single move can pan to the edge and start a turn before the scroll
// event arrives. Read the same viewport snapshot for clipping and neighbors.
function useViewportPosition(ref: RefObject<HTMLElement | null>, enabled: boolean) {
  const subscribe = useCallback((notify: () => void) => {
    const viewport = enabled && ref.current;
    if (!viewport) return () => {};
    viewport.addEventListener("scroll", notify);
    return () => viewport.removeEventListener("scroll", notify);
  }, [ref, enabled]);
  return {
    x: useSyncExternalStore(subscribe, () => enabled ? ref.current?.scrollLeft ?? 0 : 0),
    y: useSyncExternalStore(subscribe, () => enabled ? ref.current?.scrollTop ?? 0 : 0),
  };
}

export function PageNavigatorPanel({
  document,
  currentPage,
  onSelect,
  compact = false,
}: {
  document: PDFDocumentProxy;
  currentPage: number;
  onSelect(page: number): void;
  compact?: boolean;
}) {
  const t = useMessages("reader");
  const [gridOpen, setGridOpen] = useState(false);
  const [draftPage, setDraftPage] = useState<number | null>(null);
  const pendingPage = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectRef = useRef(onSelect);
  useLayoutEffect(() => { selectRef.current = onSelect; }, [onSelect]);
  const page = draftPage ?? currentPage;
  const cancelPreview = useCallback(() => {
    clearTimeout(timer.current ?? undefined);
    timer.current = null;
  }, []);
  const finish = useCallback(() => {
    const target = pendingPage.current;
    if (target === null) return;
    pendingPage.current = null;
    cancelPreview();
    setDraftPage(null);
    selectRef.current(target);
  }, [cancelPreview]);
  useEffect(() => cancelPreview, [cancelPreview]);
  const scrubbing = draftPage !== null;
  useEffect(() => {
    if (!scrubbing) return;
    // Native range controls own dragging, including release outside the track.
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    window.addEventListener("blur", finish);
    return () => {
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      window.removeEventListener("blur", finish);
    };
  }, [finish, scrubbing]);

  return (
    <>
      <DialogTrigger isOpen={gridOpen} onOpenChange={setGridOpen}>
        <Button className="reader-page-indicator" aria-label={t("openPageGrid", { page, numPages: document.numPages })}>
          <span aria-label={t("pageLocation")}>{page} / {document.numPages}</span><ChevronDown size={14} aria-hidden="true" />
        </Button>
        <ModalOverlay className="reader-panel-backdrop" isDismissable>
          <Modal className="reader-panel reader-page-grid-dialog">
            <Dialog aria-label={t("pageOverview")} data-no-native-selection>
              <header className="reader-panel__header"><strong>{t("pageOverview")}</strong>
                <Button className="icon-button" aria-label={t("closePageOverview")} onPress={() => setGridOpen(false)}><X size={21} aria-hidden="true" /></Button>
              </header>
              <ReaderPageGrid document={document} currentPage={currentPage} onSelect={page => { onSelect(page); setGridOpen(false); }} />
            </Dialog>
          </Modal>
        </ModalOverlay>
      </DialogTrigger>
      {!compact && <PagePreviewStrip document={document} page={page}
        onChange={next => {
          pendingPage.current = next;
          setDraftPage(next);
          cancelPreview();
          // Page numbers follow the finger immediately; expensive page rendering
          // waits for a short pause and never queues intermediate destinations.
          timer.current = setTimeout(() => {
            timer.current = null;
            selectRef.current(next);
          }, 120);
        }}
        onFinish={finish}
      />}
    </>
  );
}

// Mount the size observer with the strip it measures. Compact practice navigation
// has no strip; returning to normal reading creates a fresh measurement.
function PagePreviewStrip({ document, page, onChange, onFinish }: {
  document: PDFDocumentProxy;
  page: number;
  onChange(page: number): void;
  onFinish(): void;
}) {
  const t = useMessages("reader");
  const panelRef = useRef<HTMLElement>(null);
  const size = useElementSize(panelRef);
  useLayoutEffect(() => {
    const shell = panelRef.current?.closest<HTMLElement>(".reader-shell");
    if (!shell || !size.height) return;
    shell.style.setProperty("--reader-preview-height", `${panelRef.current!.getBoundingClientRect().height}px`);
    return () => { shell.style.removeProperty("--reader-preview-height"); };
  }, [size.height]);
  // Sample the document at a density that leaves gaps between resting thumbnails.
  // The range input still addresses every page, including those not sampled.
  const count = Math.min(document.numPages, 40, Math.max(1, Math.floor((size.width - 40) / 20) + 1));
  const activeIndex = document.numPages === 1 ? 0 : Math.round((page - 1) / (document.numPages - 1) * (count - 1));
  const thumbnails = Array.from({ length: count }, (_, index) =>
    count === 1 ? 1 : 1 + Math.round(index * (document.numPages - 1) / (count - 1)),
  );
  return (
    <nav className="page-preview-strip" aria-label={t("pageThumbnails")} ref={panelRef}
      style={{ width: `${42 + (Math.min(document.numPages, 40) - 1) * 20}px` }}>
      <div className="page-preview-strip__track" aria-hidden="true">
        {thumbnails.map((number, index) => (
          <div className="page-preview-strip__thumbnail" key={index}
            data-active={index === activeIndex || undefined}
            style={{ left: `${count === 1 ? 50 : index / (count - 1) * 100}%` }}>
            <PdfPageThumbnail document={document} pageNumber={index === activeIndex ? page : number} />
          </div>
        ))}
      </div>
      <input type="range" className="page-preview-strip__slider" aria-label={t("jumpToPage")}
        min={1} max={document.numPages} step={1} value={page}
        aria-valuetext={t("pagePositionOfTotal", { page, numPages: document.numPages })}
        disabled={document.numPages === 1}
        onChange={event => onChange(Number(event.target.value))}
        onKeyUp={onFinish}
        onBlur={onFinish}
      />
    </nav>
  );
}

function PdfPageThumbnail({
  document,
  pageNumber,
}: {
  document: PDFDocumentProxy;
  pageNumber: number;
}) {
  const aspectRatio = usePdfPageAspectRatio(document, pageNumber);
  return (
    <PdfPageCanvas
      presentation={false}
      className="pdf-thumbnail"
      document={document}
      pageNumber={pageNumber}
      width={42}
      aspectRatio={aspectRatio}
    />
  );
}

function AnnotatedPdfPage({
  document,
  pageNumber,
  width: renderedWidth,
  aspectRatio,
  annotationProps,
  onPageRenderStart,
  interactionRef,
  priority,
  maxPixels,
  mode,
}: {
  document: PDFDocumentProxy;
  pageNumber: number;
  width: number;
  aspectRatio?: number;
  annotationProps: AnnotationPageProps;
  onPageRenderStart?(page: number): PdfPageRenderLease;
  interactionRef?: RefObject<AnnotationInteractionHandle | null>;
  priority?: number;
  maxPixels?: number;
  mode?: "continuous";
}) {
  const box = annotationProps.playingBox;
  const resolvedAspectRatio = usePdfPageAspectRatio(
    document,
    pageNumber,
    aspectRatio,
  );
  return (
    <div
      onPointerDownCapture={event => {
        if (event.pointerType !== "pen" || event.button !== 0 || !annotationProps.onPencilStart) return;
        // Commit the existing editor before this same event reaches the SVG.
        // Its bubble handler then records the initial contact without replay.
        flushSync(annotationProps.onPencilStart);
      }}
      className="annotated-pdf-page"
      onContextMenu={event => {
        if (!(event.target instanceof Element) || !event.target.closest('input, textarea, [contenteditable="true"]')) event.preventDefault();
      }}
      style={{
        width: renderedWidth,
        height: renderedWidth / resolvedAspectRatio,
      }}
    >
      <PdfPageCanvas
        document={document}
        pageNumber={pageNumber}
        width={renderedWidth}
        aspectRatio={resolvedAspectRatio}
        onRenderStart={onPageRenderStart}
        priority={priority}
        maxPixels={maxPixels}
        mode={mode}
      />
      {box?.page === pageNumber && !annotationProps.editing && <div aria-hidden="true" className="pdf-playing-box" style={{
        left: box.left * 100 + '%', top: box.top * 100 + '%',
        width: (box.right - box.left) * 100 + '%', height: (box.bottom - box.top) * 100 + '%',
      }} />}
      <Suspense fallback={null}>
        <AnnotationOverlay
          {...annotationProps}
          interactionRef={interactionRef}
          key={pageNumber}
          pageNumber={pageNumber}
          pageAspectRatio={resolvedAspectRatio}
        />
      </Suspense>
    </div>
  );
}
