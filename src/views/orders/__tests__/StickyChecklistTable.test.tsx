// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { StickyChecklistTable, type StickyTableColumn } from '../StickyChecklistTable';

function makeRect(overrides: Partial<DOMRect>): DOMRect {
  const top = overrides.top ?? 0;
  const left = overrides.left ?? 0;
  const width = overrides.width ?? 100;
  const height = overrides.height ?? 40;
  return {
    top,
    left,
    width,
    height,
    right: overrides.right ?? left + width,
    bottom: overrides.bottom ?? top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

const SAMPLE_COLUMNS: StickyTableColumn[] = [
  { key: 'order', content: 'Order' },
  { key: 'client', content: 'Client / Product' },
  { key: 'step_1', content: '#1 Confirm', align: 'center', title: '#1 Order Confirmed' },
  { key: 'bom', content: 'BOM', align: 'center' },
];

describe('StickyChecklistTable', () => {
  const originalRaf = window.requestAnimationFrame;
  const originalCancelRaf = window.cancelAnimationFrame;
  let rafQueue: FrameRequestCallback[] = [];

  const flushRaf = () => {
    const callbacks = rafQueue;
    rafQueue = [];
    callbacks.forEach((cb) => cb(0));
  };

  beforeEach(() => {
    rafQueue = [];
    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    window.cancelAnimationFrame = vi.fn(() => {
      rafQueue = [];
    });
  });

  afterEach(() => {
    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('keeps a single accessible set of columnheaders by marking the mirror aria-hidden', () => {
    render(
      <StickyChecklistTable columns={SAMPLE_COLUMNS}>
        <tbody>
          <tr>
            <td>ORD-1</td>
            <td>Acme</td>
            <td>Yes</td>
            <td>2/2</td>
          </tr>
        </tbody>
      </StickyChecklistTable>
    );

    const headers = screen.getAllByRole('columnheader');
    expect(headers).toHaveLength(4);
    expect(headers.map((h) => h.textContent)).toEqual([
      'Order',
      'Client / Product',
      '#1 Confirm',
      'BOM',
    ]);

    const mirror = document.querySelector('[data-sticky-header-mirror="true"]') as HTMLElement;
    expect(mirror).toBeInTheDocument();
    expect(mirror.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it('docks beneath stuck navbar and hides when above fold or scrolled past table bottom', () => {
    const header = document.createElement('header');
    header.style.position = 'sticky';
    header.style.top = '0px';
    vi.spyOn(header, 'getBoundingClientRect').mockReturnValue(
      makeRect({ top: 0, bottom: 64, height: 64, width: 1200 })
    );
    document.body.appendChild(header);

    const toolbar = document.createElement('div');
    toolbar.setAttribute('data-orders-sticky-toolbar', '');
    toolbar.style.position = 'sticky';
    toolbar.style.top = '64px';
    let toolbarTop = 64;
    let toolbarBottom = 160;
    vi.spyOn(toolbar, 'getBoundingClientRect').mockImplementation(() =>
      makeRect({ top: toolbarTop, bottom: toolbarBottom, height: toolbarBottom - toolbarTop, width: 1200 })
    );
    document.body.appendChild(toolbar);

    const { container } = render(
      <StickyChecklistTable columns={SAMPLE_COLUMNS}>
        <tbody>
          <tr>
            <td>ORD-1</td>
            <td>Acme</td>
            <td>Yes</td>
            <td>2/2</td>
          </tr>
        </tbody>
      </StickyChecklistTable>
    );

    const table = container.querySelector('table') as HTMLTableElement;
    const thead = container.querySelector('thead') as HTMLTableSectionElement;
    const mirror = container.querySelector('[data-sticky-header-mirror="true"]') as HTMLElement;
    const stickyHost = mirror.parentElement as HTMLElement;
    const root = stickyHost.parentElement as HTMLElement;

    let theadTop = 240;
    let tableBottom = 800;
    vi.spyOn(thead, 'getBoundingClientRect').mockImplementation(() =>
      makeRect({ top: theadTop, left: 0, width: 1000, height: 44 })
    );
    vi.spyOn(table, 'getBoundingClientRect').mockImplementation(() =>
      makeRect({ top: theadTop, left: 0, width: 1000, bottom: tableBottom, height: tableBottom - theadTop })
    );

    // 1. Before scroll: table header is below sticky chrome -> hidden
    act(() => {
      window.dispatchEvent(new Event('scroll'));
      flushRaf();
    });
    expect(mirror.dataset.stuck).toBe('false');
    expect(mirror.style.opacity).toBe('0');
    expect(mirror.style.pointerEvents).toBe('none');

    // 2. While toolbar is still stuck at 64..160 and thead crosses below 160 -> docks at 160px
    theadTop = 100;
    act(() => {
      window.dispatchEvent(new Event('scroll'));
      flushRaf();
    });
    expect(stickyHost.style.top).toBe('160px');
    expect(mirror.dataset.stuck).toBe('true');
    expect(mirror.style.opacity).toBe('1');
    expect(mirror.style.pointerEvents).toBe('auto');

    // 3. After toolbar scrolls away above navbar -> docks flush beneath header at 64px
    toolbarTop = -120;
    toolbarBottom = -24;
    theadTop = -50;
    tableBottom = 500;
    act(() => {
      window.dispatchEvent(new Event('scroll'));
      flushRaf();
    });
    expect(stickyHost.style.top).toBe('64px');
    expect(mirror.dataset.stuck).toBe('true');
    expect(root.style.getPropertyValue('--sticky-table-offset')).toBe('116px');

    // 4. Scrolled past table bottom (tableBottom <= stickyTop + headerHeight) -> hides cleanly
    tableBottom = 90;
    act(() => {
      window.dispatchEvent(new Event('scroll'));
      flushRaf();
    });
    expect(mirror.dataset.stuck).toBe('false');
    expect(mirror.style.opacity).toBe('0');
    expect(mirror.style.pointerEvents).toBe('none');
  });

  it('mirrors horizontal scrollLeft onto header track and toggles data-scrolled-x shadow flag', () => {
    const { container } = render(
      <StickyChecklistTable columns={SAMPLE_COLUMNS}>
        <tbody>
          <tr>
            <td>ORD-1</td>
            <td>Acme</td>
            <td>Yes</td>
            <td>2/2</td>
          </tr>
        </tbody>
      </StickyChecklistTable>
    );

    const scrollWrapper = container.querySelector('.overflow-x-auto') as HTMLDivElement;
    const mirror = container.querySelector('[data-sticky-header-mirror="true"]') as HTMLElement;
    const track = mirror.firstElementChild as HTMLElement;
    const root = mirror.parentElement!.parentElement as HTMLElement;

    expect(root.dataset.scrolledX).toBe('false');
    expect(track.style.transform).toMatch(/^translate3d\(0px,\s*0(px)?,\s*0(px)?\)$/);

    Object.defineProperty(scrollWrapper, 'scrollLeft', { value: 140, configurable: true });
    act(() => {
      scrollWrapper.dispatchEvent(new Event('scroll'));
      flushRaf();
    });

    expect(root.dataset.scrolledX).toBe('true');
    expect(track.style.transform).toMatch(/^translate3d\(-140px,\s*0(px)?,\s*0(px)?\)$/);
  });

  it('skips redundant DOM style and dataset writes on scroll frames with unchanged sticky geometry', async () => {
    const { container } = render(
      <StickyChecklistTable columns={SAMPLE_COLUMNS}>
        <tbody>
          <tr>
            <td>ORD-1</td>
            <td>Acme</td>
            <td>Yes</td>
            <td>2/2</td>
          </tr>
        </tbody>
      </StickyChecklistTable>
    );

    const table = container.querySelector('table') as HTMLTableElement;
    const thead = container.querySelector('thead') as HTMLTableSectionElement;
    const mirror = container.querySelector('[data-sticky-header-mirror="true"]') as HTMLElement;
    const stickyHost = mirror.parentElement as HTMLElement;
    const root = stickyHost.parentElement as HTMLElement;

    let theadTop = 100;
    vi.spyOn(thead, 'getBoundingClientRect').mockImplementation(() =>
      makeRect({ top: theadTop, left: 0, width: 1000, height: 44 })
    );
    vi.spyOn(table, 'getBoundingClientRect').mockImplementation(() =>
      makeRect({ top: theadTop, left: 0, width: 1000, bottom: 800, height: 700 })
    );

    // Prime initial state on first scroll frame
    act(() => {
      window.dispatchEvent(new Event('scroll'));
      flushRaf();
    });

    const setPropSpy = vi.spyOn(root.style, 'setProperty');
    const hostTopSpy = vi.spyOn(stickyHost.style, 'top', 'set');
    const mirrorOpacitySpy = vi.spyOn(mirror.style, 'opacity', 'set');
    const mutatedAttrs: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const r of records) {
        if (r.attributeName) mutatedAttrs.push(r.attributeName);
      }
    });
    observer.observe(mirror, { attributes: true, attributeFilter: ['data-stuck'] });
    observer.observe(root, { attributes: true, attributeFilter: ['data-scrolled-x'] });

    // Repeated vertical scroll frames with identical stickyTop / headerHeight / isStuck / scrollLeft
    act(() => {
      window.dispatchEvent(new Event('scroll'));
      flushRaf();
      window.dispatchEvent(new Event('scroll'));
      flushRaf();
    });
    await Promise.resolve();

    expect(setPropSpy).not.toHaveBeenCalled();
    expect(hostTopSpy).not.toHaveBeenCalled();
    expect(mirrorOpacitySpy).not.toHaveBeenCalled();
    expect(mutatedAttrs).toEqual([]);

    // Changing sticky geometry (crosses stuck threshold) MUST still update styles and data attributes
    const header = document.createElement('header');
    header.style.position = 'sticky';
    header.style.top = '0px';
    vi.spyOn(header, 'getBoundingClientRect').mockReturnValue(
      makeRect({ top: 0, bottom: 64, height: 64, width: 1200 })
    );
    document.body.appendChild(header);
    theadTop = -20;

    act(() => {
      window.dispatchEvent(new Event('resize'));
      flushRaf();
    });
    await Promise.resolve();

    expect(setPropSpy).toHaveBeenCalledWith('--sticky-table-offset', '116px');
    expect(hostTopSpy).toHaveBeenCalledWith('64px');
    expect(mirrorOpacitySpy).toHaveBeenCalledWith('1');
    expect(mirror.dataset.stuck).toBe('true');
    expect(mutatedAttrs).toEqual(['data-stuck']);

    observer.disconnect();
  });
});
