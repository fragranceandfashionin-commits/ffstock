import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { classNames } from '@/lib/utils';

export type StickyTableColumn = {
  key: string;
  content: ReactNode;
  align?: 'left' | 'center' | 'right';
  className?: string;
  title?: string;
};

export type StickyChecklistTableProps = {
  columns: StickyTableColumn[];
  headerRowClassName?: string;
  tableClassName?: string;
  stickyFirstColumn?: boolean;
  children: ReactNode;
};

const STICKY_CHROME_SELECTOR = 'header, [data-orders-sticky-toolbar]';

type CachedStickyChrome = {
  el: HTMLElement;
  cssTop: number;
};

function getCssTopPx(el: HTMLElement): number | null {
  const style = window.getComputedStyle(el);
  if (style.position !== 'sticky') return null;
  const parsed = parseFloat(style.top);
  return Number.isFinite(parsed) ? parsed : 0;
}

function collectStickyChromeElements(): CachedStickyChrome[] {
  const chromeEls = document.querySelectorAll<HTMLElement>(STICKY_CHROME_SELECTOR);
  const result: CachedStickyChrome[] = [];
  for (const el of chromeEls) {
    const cssTop = getCssTopPx(el);
    if (cssTop !== null) {
      result.push({ el, cssTop });
    }
  }
  return result;
}

/**
 * Computes the lower edge of any currently stuck page chrome (AppShell header
 * and OrdersFilterToolbar sticky bar while it remains pinned above the table).
 * Uses cached element references & computed top offsets so scroll rAF frames
 * avoid querySelectorAll and getComputedStyle calls.
 */
function measureActiveStickyChromeBottom(cached: CachedStickyChrome[]): number {
  let bottom = 0;

  for (const { el, cssTop } of cached) {
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0 || rect.bottom <= 0) continue;

    // Include only elements that are currently stuck at (or pushing past) their top offset.
    if (rect.top <= cssTop + 1.5) {
      bottom = Math.max(bottom, rect.bottom);
    }
  }

  return Math.max(0, Math.floor(bottom));
}

function getAlignmentFlexClass(align: StickyTableColumn['align']): string {
  if (align === 'center') return 'justify-center text-center';
  if (align === 'right') return 'justify-end text-right';
  return 'justify-start text-left';
}

/**
 * Horizontally scrollable table shell with a pinned visual header mirror.
 *
 * Why a mirror instead of CSS `thead { position: sticky }`?
 * Setting `overflow-x: auto` on the table wrapper implicitly computes
 * `overflow-y: auto` per CSS Overflow Level 3, trapping a native sticky `<thead>`
 * inside a non-scrolling wrapper so it disappears on page scroll.
 *
 * This shell keeps the single semantic `<table>` untouched for screen readers,
 * copy/paste, and print, while docking an `aria-hidden` pixel-synced header bar
 * flush beneath the active sticky page chrome with zero React re-renders on scroll.
 */
export function StickyChecklistTable({
  columns,
  headerRowClassName,
  tableClassName,
  stickyFirstColumn = true,
  children,
}: StickyChecklistTableProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const tableRef = useRef<HTMLTableElement | null>(null);
  const theadRef = useRef<HTMLTableSectionElement | null>(null);
  const stickyHostRef = useRef<HTMLDivElement | null>(null);
  const mirrorBarRef = useRef<HTMLDivElement | null>(null);
  const mirrorTrackRef = useRef<HTMLDivElement | null>(null);
  const mirrorCellRefs = useRef<(HTMLDivElement | null)[]>([]);
  const mirrorPinnedFirstRef = useRef<HTMLDivElement | null>(null);

  const columnCount = columns.length;
  const headerHeightRef = useRef<number>(0);
  const stickyChromeRef = useRef<CachedStickyChrome[] | null>(null);
  const lastAppliedRef = useRef<{
    stickyTop: number;
    isStuck: boolean;
    scrollLeft: number;
    isScrolledX: boolean;
    offsetPx: number;
  } | null>(null);

  const sync = useCallback(
    (measureColumns: boolean) => {
      const root = rootRef.current;
      const scrollEl = scrollRef.current;
      const tableEl = tableRef.current;
      const theadEl = theadRef.current;
      const stickyHost = stickyHostRef.current;
      const mirrorBar = mirrorBarRef.current;
      const mirrorTrack = mirrorTrackRef.current;
      if (!root || !scrollEl || !tableEl || !theadEl || !stickyHost || !mirrorBar || !mirrorTrack) {
        return;
      }

      // Refresh cached sticky chrome elements on first measure, resize/full sync, or if any node detached.
      let cachedChrome = stickyChromeRef.current;
      if (
        measureColumns ||
        cachedChrome === null ||
        cachedChrome.some((item) => !item.el.isConnected)
      ) {
        cachedChrome = collectStickyChromeElements();
        stickyChromeRef.current = cachedChrome;
      }

      // Batch layout reads before mutating styles to avoid layout thrashing.
      const stickyTop = measureActiveStickyChromeBottom(cachedChrome);
      const theadRect = theadEl.getBoundingClientRect();
      const tableRect = tableEl.getBoundingClientRect();
      const scrollLeft = scrollEl.scrollLeft;
      const colMetrics: Array<{ left: number; width: number }> = [];
      if (measureColumns) {
        const thNodes = theadEl.querySelectorAll<HTMLTableCellElement>('th');
        for (let i = 0; i < thNodes.length; i += 1) {
          const rect = thNodes[i].getBoundingClientRect();
          colMetrics.push({
            left: rect.left - tableRect.left,
            width: rect.width,
          });
        }
      }

      const headerHeight = theadRect.height || headerHeightRef.current;
      if (theadRect.height > 0) {
        headerHeightRef.current = theadRect.height;
      }

      // Dock mirror when the real thead crosses beneath the active sticky chrome,
      // and hide it once the table bottom approaches so it never overhangs below.
      const isStuck =
        headerHeight > 0 &&
        theadRect.top < stickyTop &&
        tableRect.bottom > stickyTop + headerHeight;
      const isScrolledX = scrollLeft > 0;
      const offsetPx = Math.ceil(stickyTop + headerHeight + 8);
      const prev = lastAppliedRef.current;

      if (!prev || prev.stickyTop !== stickyTop) {
        stickyHost.style.top = `${stickyTop}px`;
      }
      if (!prev || prev.isStuck !== isStuck) {
        mirrorBar.style.opacity = isStuck ? '1' : '0';
        mirrorBar.style.pointerEvents = isStuck ? 'auto' : 'none';
        mirrorBar.dataset.stuck = isStuck ? 'true' : 'false';
      }
      if (!prev || prev.scrollLeft !== scrollLeft) {
        mirrorTrack.style.transform = `translate3d(${-scrollLeft}px, 0, 0)`;
      }
      if (!prev || prev.isScrolledX !== isScrolledX) {
        root.dataset.scrolledX = isScrolledX ? 'true' : 'false';
      }
      if (!prev || prev.offsetPx !== offsetPx) {
        root.style.setProperty('--sticky-table-offset', `${offsetPx}px`);
      }

      lastAppliedRef.current = {
        stickyTop,
        isStuck,
        scrollLeft,
        isScrolledX,
        offsetPx,
      };

      if (!measureColumns) return;

      mirrorBar.style.height = `${headerHeight}px`;
      mirrorTrack.style.width = `${tableRect.width}px`;

      if (stickyFirstColumn && colMetrics[0] && mirrorPinnedFirstRef.current) {
        mirrorPinnedFirstRef.current.style.width = `${colMetrics[0].width}px`;
      }

      for (let i = 0; i < colMetrics.length; i += 1) {
        const cell = mirrorCellRefs.current[i];
        if (!cell) continue;
        cell.style.left = `${colMetrics[i].left}px`;
        cell.style.width = `${colMetrics[i].width}px`;
      }
    },
    [stickyFirstColumn]
  );

  useLayoutEffect(() => {
    mirrorCellRefs.current.length = columnCount;
    sync(true);
  }, [columnCount, columns, sync]);

  useEffect(() => {
    let rafId: number | null = null;
    let pendingFullSync = false;

    const scheduleSync = (full: boolean) => {
      if (full) pendingFullSync = true;
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        const runFull = pendingFullSync;
        pendingFullSync = false;
        sync(runFull);
      });
    };

    const handleWindowScroll = () => scheduleSync(false);
    const handleContainerScroll = () => scheduleSync(false);
    const handleResize = () => scheduleSync(true);

    const scrollEl = scrollRef.current;
    scrollEl?.addEventListener('scroll', handleContainerScroll, { passive: true });
    window.addEventListener('scroll', handleWindowScroll, { passive: true });
    window.addEventListener('resize', handleResize);

    // Forward horizontal trackpad/wheel scrolling when cursor rests on the stuck header.
    const mirrorBar = mirrorBarRef.current;
    const handleMirrorWheel = (e: WheelEvent) => {
      if (!scrollEl || e.deltaX === 0) return;
      scrollEl.scrollLeft += e.deltaX;
    };
    mirrorBar?.addEventListener('wheel', handleMirrorWheel, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => scheduleSync(true));
      if (tableRef.current) resizeObserver.observe(tableRef.current);
      if (scrollRef.current) resizeObserver.observe(scrollRef.current);
      if (theadRef.current) resizeObserver.observe(theadRef.current);
      const chromeNodes = collectStickyChromeElements();
      stickyChromeRef.current = chromeNodes;
      chromeNodes.forEach(({ el }) => resizeObserver?.observe(el));
    }

    let mutationObserver: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined' && document.body) {
      const touchesStickyChrome = (nodes: NodeList): boolean => {
        for (const node of nodes) {
          if (node.nodeType !== 1) continue;
          const el = node as Element;
          if (el.matches(STICKY_CHROME_SELECTOR) || el.querySelector(STICKY_CHROME_SELECTOR)) {
            return true;
          }
        }
        return false;
      };
      mutationObserver = new MutationObserver((mutations) => {
        for (const m of mutations) {
          if (touchesStickyChrome(m.addedNodes) || touchesStickyChrome(m.removedNodes)) {
            const refreshed = collectStickyChromeElements();
            stickyChromeRef.current = refreshed;
            refreshed.forEach(({ el }) => resizeObserver?.observe(el));
            scheduleSync(true);
            break;
          }
        }
      });
      mutationObserver.observe(document.body, { childList: true, subtree: true });
    }

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      scrollEl?.removeEventListener('scroll', handleContainerScroll);
      window.removeEventListener('scroll', handleWindowScroll);
      window.removeEventListener('resize', handleResize);
      mirrorBar?.removeEventListener('wheel', handleMirrorWheel);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [sync]);

  const firstCol = columns[0];

  return (
    <div ref={rootRef} data-scrolled-x="false" className="relative w-full max-w-full">
      {/* Zero-height sticky host keeps the floating header aligned with the table card
          and prevents it from overhanging below the table container. */}
      <div
        ref={stickyHostRef}
        aria-hidden="true"
        className="sticky top-0 z-20 h-0 pointer-events-none print:hidden"
      >
        <div
          ref={mirrorBarRef}
          data-sticky-header-mirror="true"
          data-stuck="false"
          className={classNames(
            'relative w-full overflow-hidden border-x border-b border-slate-200 bg-slate-50 shadow-sm opacity-0 transition-opacity duration-100',
            headerRowClassName
          )}
        >
          <div ref={mirrorTrackRef} className="relative h-full will-change-transform">
            {columns.map((col, idx) => {
              if (stickyFirstColumn && idx === 0) return null;
              return (
                <div
                  key={col.key}
                  ref={(el) => {
                    mirrorCellRefs.current[idx] = el;
                  }}
                  title={col.title}
                  className={classNames(
                    'absolute inset-y-0 flex items-center box-border',
                    getAlignmentFlexClass(col.align),
                    col.className
                  )}
                >
                  {col.content}
                </div>
              );
            })}
          </div>

          {stickyFirstColumn && firstCol && (
            <div
              ref={mirrorPinnedFirstRef}
              title={firstCol.title}
              className={classNames(
                'sticky-table-col absolute inset-y-0 left-0 z-10 flex items-center bg-slate-50 box-border',
                getAlignmentFlexClass(firstCol.align),
                firstCol.className
              )}
            >
              {firstCol.content}
            </div>
          )}
        </div>
      </div>

      {/* Single semantic, horizontally scrollable table */}
      <div
        ref={scrollRef}
        className="w-full max-w-full rounded-2xl border border-slate-200/90 bg-white shadow-sm overflow-x-auto"
      >
        <table ref={tableRef} className={classNames('w-full text-left border-collapse', tableClassName)}>
          <thead ref={theadRef}>
            <tr className={classNames('border-b border-slate-200 bg-slate-50/90', headerRowClassName)}>
              {columns.map((col, idx) => (
                <th
                  key={col.key}
                  title={col.title}
                  className={classNames(
                    col.align === 'center' && 'text-center',
                    col.align === 'right' && 'text-right',
                    stickyFirstColumn && idx === 0 && 'sticky left-0 z-10 bg-slate-50 sticky-table-col',
                    col.className
                  )}
                >
                  {col.content}
                </th>
              ))}
            </tr>
          </thead>
          {children}
        </table>
      </div>
    </div>
  );
}
