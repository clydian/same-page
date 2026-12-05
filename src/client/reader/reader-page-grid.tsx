import { useMessages } from "../../i18n";
import { useCallback, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Button } from "react-aria-components";
import type { PDFDocumentProxy } from "./pdf-document";
import { PdfPageCanvas } from "./pdf-page";
import { usePdfPageAspectRatio } from "./use-pdf-page-geometry";
import { useElementSize } from "./use-element-size";

const ROW_HEIGHT = 174;

export function ReaderPageGrid({ document, currentPage, onSelect }: {
  document: PDFDocumentProxy;
  currentPage: number;
  onSelect(page: number): void;
}) {
  const t = useMessages("reader");
  const viewport = useRef<HTMLDivElement>(null);
  const size = useElementSize(viewport);
  const columns = Math.max(2, Math.floor(size.width / 112));
  const initialPage = useRef(currentPage);
  const pendingFocus = useRef<number | null>(null);
  // Only visible rows render PDF canvases, even for very long scores.
  // eslint-disable-next-line react-hooks/incompatible-library
  const rows = useVirtualizer({
    count: Math.ceil(document.numPages / columns),
    getScrollElement: () => viewport.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 1,
  });
  useLayoutEffect(() => {
    if (size.width > 0) rows.scrollToIndex(Math.floor((initialPage.current - 1) / columns), { align: "center" });
  }, [columns, size.width, rows]);

  const visibleRows = rows.getVirtualItems();
  const focusPendingPage = useCallback(() => {
    const requested = pendingFocus.current;
    if (requested === null) return;
    const button = viewport.current?.querySelector<HTMLButtonElement>(`[data-grid-page="${requested}"]`);
    if (!button) return;
    pendingFocus.current = null;
    button.focus({ preventScroll: true });
  }, []);
  // A thumbnail outside the rendered rows can only receive focus after it mounts.
  useLayoutEffect(focusPendingPage, [focusPendingPage, visibleRows]);

  const handleBoundaryKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || (event.key !== "Home" && event.key !== "End")) return;
    event.preventDefault();
    const first = event.key === "Home";
    const page = first ? 1 : document.numPages;
    pendingFocus.current = page;
    rows.scrollToIndex(Math.floor((page - 1) / columns), { align: first ? "start" : "end" });
    focusPendingPage();
  };

  return <div className="reader-page-grid" ref={viewport} tabIndex={0} aria-label={t("browseAllPages")} onKeyDown={handleBoundaryKey}>
    <div style={{ height: rows.getTotalSize(), position: "relative" }}>
      {visibleRows.map(row => <div key={row.index} className="reader-page-grid__row"
        style={{ transform: `translateY(${row.start}px)`, height: ROW_HEIGHT, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {Array.from({ length: Math.min(columns, document.numPages - row.index * columns) }, (_, index) => {
          const page = row.index * columns + index + 1;
          return <Button key={page} className="reader-page-grid__page" data-grid-page={page} aria-label={t("pageLabel", { page })}
            aria-current={page === currentPage ? "page" : undefined} onPress={() => onSelect(page)}>
            <GridThumbnail document={document} page={page} />
            <span>{page}</span>
          </Button>;
        })}
      </div>)}
    </div>
  </div>;
}

function GridThumbnail({ document, page }: { document: PDFDocumentProxy; page: number }) {
  const aspectRatio = usePdfPageAspectRatio(document, page);
  return <div className="reader-page-grid__paper" aria-hidden="true">
    <PdfPageCanvas document={document} pageNumber={page} presentation={false}
      width={Math.min(88, 116 * aspectRatio)} aspectRatio={aspectRatio} />
  </div>;
}
