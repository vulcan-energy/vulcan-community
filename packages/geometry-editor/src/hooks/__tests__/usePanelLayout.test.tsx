// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment jsdom
import React, {
  type CSSProperties,
  createRef,
  forwardRef,
  useImperativeHandle,
  useCallback,
  useRef,
} from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  peopleListHeight,
  usePanelLayout,
  type PanelRect,
} from '../usePanelLayout';

const STAGE_SIZE = Object.freeze({ width: 1000, height: 800 });
// The canvas's width as the window gives it; a test that resizes the window changes it.
let canvasWidthPx: number = STAGE_SIZE.width;
let canvasHeightPx: number = STAGE_SIZE.height;
const FILEBAR_HEIGHT_PX = 46;
const ELEMENTS_KEY = 'vulcan.geometryCanvas.panels.v3.elements';

type PanelLayoutHandle = ReturnType<typeof usePanelLayout>;

type PanelLayoutHarnessProps = Readonly<{
  hostTopInsetPx: number;
  filebarWidthPx?: number;
  elementsExtraHeightPx?: number;
}>;

const rect = (width: number, height: number): DOMRect => ({
  x: 0,
  y: 0,
  top: 0,
  right: width,
  bottom: height,
  left: 0,
  width,
  height,
  toJSON: () => ({}),
});

const PanelLayoutHarness = forwardRef<PanelLayoutHandle, PanelLayoutHarnessProps>(
  function PanelLayoutHarness({ hostTopInsetPx, filebarWidthPx = 700, elementsExtraHeightPx = 0 }, forwardedRef) {
    const containerRef = useRef<HTMLDivElement>(null);
    const layout = usePanelLayout(STAGE_SIZE, containerRef, elementsExtraHeightPx);

    const setCanvasRef = useCallback((canvas: HTMLDivElement | null) => {
      if (canvas === null) return;
      Object.defineProperty(canvas, 'getBoundingClientRect', {
        configurable: true,
        value: () => rect(canvasWidthPx, canvasHeightPx),
      });
    }, []);

    // jsdom does no layout: the File bar reports a 46 px tall bar at the top, wide enough by
    // default to reach over the right-hand panels.
    const setFilebarRef = useCallback((filebar: HTMLDivElement | null) => {
      if (filebar === null) return;
      Object.defineProperty(filebar, 'offsetHeight', { configurable: true, value: FILEBAR_HEIGHT_PX });
      Object.defineProperty(filebar, 'offsetWidth', { configurable: true, value: filebarWidthPx });
    }, [filebarWidthPx]);

    useImperativeHandle(forwardedRef, () => layout, [layout]);

    return (
      <div
        ref={setCanvasRef}
        className="geometry-canvas geometry-canvas-fullscreen"
        style={{
          '--geometry-canvas-host-top-inset': `${hostTopInsetPx}px`,
        } as CSSProperties}
      >
        <div className="overlay-filebar" ref={setFilebarRef} />
        <div ref={containerRef} />
      </div>
    );
  },
);

async function renderSettledLayout(hostTopInsetPx: number, filebarWidthPx?: number, elementsExtraHeightPx?: number, settledDetailsX = 648) {
  const layoutRef = createRef<PanelLayoutHandle>();
  const view = render(
    <PanelLayoutHarness
      ref={layoutRef}
      hostTopInsetPx={hostTopInsetPx}
      filebarWidthPx={filebarWidthPx}
      elementsExtraHeightPx={elementsExtraHeightPx}
    />,
  );
  const firstPaintElementsRect = layoutRef.current?.elementsRect;
  const firstPaintDetailsRect = layoutRef.current?.detailsRect;

  // Docked Details is positioned on a zero-delay callback. Waiting for its
  // right-aligned x coordinate also proves all mount-time layout work settled.
  await waitFor(() => {
    expect(layoutRef.current?.detailsRect.x).toBe(settledDetailsX);
  });

  if (!layoutRef.current) throw new Error('Panel layout harness did not expose its layout');
  return { firstPaintDetailsRect, firstPaintElementsRect, layoutRef, view };
}

function expectRect(actual: PanelRect, expected: PanelRect) {
  expect(actual).toEqual(expected);
}

describe('usePanelLayout composition insets', () => {
  beforeEach(() => {
    window.localStorage.clear();
    canvasWidthPx = STAGE_SIZE.width;
    canvasHeightPx = STAGE_SIZE.height;
  });

  it('opens the panels level with the File bar top when they start right of it', async () => {
    const { layoutRef, view } = await renderSettledLayout(0, 300);
    expectRect(layoutRef.current!.getElementsDefaultRect(), { x: 568, y: 12, width: 420, height: 298 });
    expectRect(layoutRef.current!.getDetailsDefaultRect(), { x: 648, y: 322, width: 340, height: 800 - 12 - 322 });
    view.unmount();
  });

  it.each([
    {
      composition: 'Community desktop',
      hostTopInsetPx: 0,
      panelTopPx: 70,
      // Elements and Details share the right column: Details takes 60% of it.
      elementsHeightPx: 275,
      detailsTopPx: 357,
    },
    {
      composition: 'Inset host desktop',
      hostTopInsetPx: 120,
      panelTopPx: 190,
      elementsHeightPx: 226,
      detailsTopPx: 428,
    },
    {
      composition: 'Inset host mobile',
      hostTopInsetPx: 160,
      panelTopPx: 230,
      // Too short to keep 360 px for Details: the Elements panel keeps its 200 px default.
      elementsHeightPx: 200,
      detailsTopPx: 442,
    },
  ])(
    'uses one coherent fresh, reset and clamp layout for $composition',
    async ({
      hostTopInsetPx,
      panelTopPx,
      elementsHeightPx,
      detailsTopPx,
      detailsHeightPx,
    }: {
      hostTopInsetPx: number;
      panelTopPx: number;
      elementsHeightPx: number;
      detailsTopPx: number;
      detailsHeightPx?: number;
    }) => {
      const {
        firstPaintDetailsRect,
        firstPaintElementsRect,
        layoutRef,
        view,
      } = await renderSettledLayout(hostTopInsetPx);
      const layout = layoutRef.current!;
      // Panels open under the File bar; Details runs to the canvas bottom.
      const expectedElements = {
        x: 568,
        y: panelTopPx,
        width: 420,
        height: elementsHeightPx,
      };
      const expectedDetails = {
        x: 648,
        y: detailsTopPx,
        width: 340,
        height: detailsHeightPx ?? STAGE_SIZE.height - 12 - detailsTopPx,
      };

      // Mount-time geometry is committed in a layout effect, so the public
      // canvas never paints the neutral placeholder rects for either host.
      expect(firstPaintElementsRect).toEqual(expectedElements);
      expect(firstPaintDetailsRect).toEqual(expectedDetails);

      // These are the rects used by double-click reset.
      expectRect(layout.getElementsDefaultRect(), expectedElements);
      expectRect(layout.getDetailsDefaultRect(), expectedDetails);

      // The same top, under a File bar that reaches over the column, must govern drag/resize clamping.
      expectRect(
        layout.clampElementsRectToCanvas({
          ...expectedElements,
          y: -100,
        }),
        {
          ...expectedElements,
          y: panelTopPx,
        },
      );
      expectRect(
        layout.clampRectToCanvas({
          ...expectedDetails,
          y: -100,
        }),
        {
          ...expectedDetails,
          y: panelTopPx,
        },
      );

      // A fresh layout starts at the double-click reset position: top right,
      // with Details docked under it.
      expectRect(layout.elementsRect, expectedElements);
      expectRect(layout.detailsRect, expectedDetails);

      await act(async () => {
        view.unmount();
      });
    },
  );

  it('docks Details under the Elements panel in a 720 px tall window, not over it', async () => {
    // A 1280x720 window under the host's 120 px header: Details takes the 306 px left under the
    // Elements panel, more than its minimum, and does not rise over the panel to keep 360 px.
    canvasHeightPx = 720;
    const { layoutRef, view } = await renderSettledLayout(120);
    const { elementsRect, detailsRect } = layoutRef.current!;
    expectRect(elementsRect, { x: 568, y: 190, width: 420, height: 200 });
    expectRect(detailsRect, { x: 648, y: 402, width: 340, height: 720 - 12 - 402 });
    view.unmount();
  });

  it('docks Details beside the Elements panel, not over it, in a window too short for both in one column', async () => {
    // 633 px tall under the 120 px header: under the panel only 219 px are left, less than Details' 240 px minimum.
    canvasHeightPx = 633;
    const { layoutRef, view } = await renderSettledLayout(120, undefined, undefined, 216);
    const { elementsRect, detailsRect, noticeRect } = layoutRef.current!;
    expect(detailsRect.x + detailsRect.width + 12).toBeLessThanOrEqual(elementsRect.x);
    expect(detailsRect.height).toBeGreaterThanOrEqual(240);
    // The notice stands where the editor does, never under the Elements panel (it is drawn over it).
    expect(noticeRect.x + noticeRect.width + 12).toBeLessThanOrEqual(elementsRect.x);
    view.unmount();
  });

  it('docks Details under the Elements panel as drawn, with its People list', async () => {
    // Two people add 24 + 2 x 29 = 82 px to the 200 px panel: Details starts under 190 + 282 + 12.
    const { layoutRef, view } = await renderSettledLayout(120, undefined, peopleListHeight(2));
    expect(peopleListHeight(2)).toBe(82);
    expectRect(layoutRef.current!.detailsRect, { x: 648, y: 484, width: 340, height: 800 - 12 - 484 });
    expect(peopleListHeight(0)).toBe(0);
    view.unmount();
  });

  it('moves the former automatic left default to the right', async () => {
    window.localStorage.setItem(
      'vulcan.geometryCanvas.panels.v3.elements',
      JSON.stringify({ rect: { x: 0, y: 190, width: 420, height: 200 } }),
    );
    const { layoutRef, view } = await renderSettledLayout(120);
    expectRect(layoutRef.current!.elementsRect, { x: 568, y: 190, width: 420, height: 226 });
    expectRect(layoutRef.current!.detailsRect, { x: 648, y: 428, width: 340, height: 360 });
    await act(async () => {
      view.unmount();
    });
  });

  it('moves the former right default under the File bar up level with its top', async () => {
    window.localStorage.setItem(
      'vulcan.geometryCanvas.panels.v3.elements',
      JSON.stringify({ rect: { x: 568, y: 70, width: 420, height: 200 } }),
    );
    const { layoutRef, view } = await renderSettledLayout(0, 300);
    expectRect(layoutRef.current!.elementsRect, { x: 568, y: 12, width: 420, height: 298 });
    await act(async () => {
      view.unmount();
    });
  });

  it('keeps a panel under a File bar that reaches over its column', async () => {
    window.localStorage.setItem(
      'vulcan.geometryCanvas.panels.v3.elements',
      JSON.stringify({ rect: { x: 568, y: 12, width: 420, height: 300 } }),
    );
    const { layoutRef, view } = await renderSettledLayout(0, 700);
    expectRect(layoutRef.current!.elementsRect, { x: 568, y: 70, width: 420, height: 300 });
    await act(async () => {
      view.unmount();
    });
  });

  it('keeps a left layout the user moved', async () => {
    const saved = { x: 0, y: 240, width: 420, height: 200 };
    window.localStorage.setItem(
      'vulcan.geometryCanvas.panels.v3.elements',
      JSON.stringify({ rect: saved }),
    );
    const { layoutRef, view } = await renderSettledLayout(120);
    expectRect(layoutRef.current!.elementsRect, saved);
    // Details docks in the right column from the panel top, since Elements is not there.
    expectRect(layoutRef.current!.detailsRect, { x: 648, y: 190, width: 340, height: 598 });
    await act(async () => {
      view.unmount();
    });
  });

  it('grows the Elements panel with a taller window until the user resizes it, also after a reload', async () => {
    // A 720 px window opens it at its 200 px default; the window grows to 900 px: it leaves Details 60% of the column.
    const elementsHeight = (canvas: number) => { const column = canvas - 190 - 12; return column - 12 - Math.round(column * 0.6); };
    canvasHeightPx = 720;
    const { layoutRef, view } = await renderSettledLayout(120);
    expect(layoutRef.current!.elementsRect.height).toBe(200);
    const resizeTo = async (height: number) => {
      canvasHeightPx = height;
      await act(async () => { window.dispatchEvent(new Event('resize')); });
    };
    await resizeTo(900);
    expect(layoutRef.current!.elementsRect.height).toBe(elementsHeight(900));
    // A layout the user has not placed is not stored.
    expect(window.localStorage.getItem(ELEMENTS_KEY)).toBeNull();
    view.unmount();

    // Reopened at 1080 px, it still follows the window.
    canvasHeightPx = 1080;
    const reopened = await renderSettledLayout(120);
    expect(reopened.layoutRef.current!.elementsRect.height).toBe(elementsHeight(1080));
    // A drag or resize pins it: it keeps that height when the window changes, and it is stored.
    await act(async () => { reopened.layoutRef.current!.setElementsRect((prev) => ({ ...prev, height: 300 })); });
    await resizeTo(900);
    expect(reopened.layoutRef.current!.elementsRect.height).toBe(300);
    expect(JSON.parse(window.localStorage.getItem(ELEMENTS_KEY)!).rect.height).toBe(300);
    // A double-click reset unpins it: the default again, nothing stored, and it follows the window.
    await act(async () => { reopened.layoutRef.current!.resetElementsRect(); });
    expect(reopened.layoutRef.current!.elementsRect.height).toBe(elementsHeight(900));
    expect(window.localStorage.getItem(ELEMENTS_KEY)).toBeNull();
    await resizeTo(1080);
    expect(reopened.layoutRef.current!.elementsRect.height).toBe(elementsHeight(1080));
    reopened.view.unmount();
  });

  it('treats a layout the released code saved at its 200 px default as not placed, at any x', async () => {
    window.localStorage.setItem(ELEMENTS_KEY, JSON.stringify({ rect: { x: 300, y: 190, width: 420, height: 200 } }));
    const { layoutRef, view } = await renderSettledLayout(120);
    expectRect(layoutRef.current!.elementsRect, { x: 568, y: 190, width: 420, height: 226 });
    expect(window.localStorage.getItem(ELEMENTS_KEY)).toBeNull();
    view.unmount();
  });

  it('keeps a saved layout the user resized to another height', async () => {
    window.localStorage.setItem(ELEMENTS_KEY, JSON.stringify({ rect: { x: 568, y: 190, width: 420, height: 300 } }));
    const { layoutRef, view } = await renderSettledLayout(120);
    expectRect(layoutRef.current!.elementsRect, { x: 568, y: 190, width: 420, height: 300 });
    view.unmount();
  });

  it('keeps a panel the user has not placed where the clamp put it when the File bar narrows', async () => {
    // The bar reaches over the column: the panel opens under it. The bar narrows ("Checking…" in place of a count):
    // the panel stays, rather than jump up level with the bar's top.
    let observed: (() => void) | null = null;
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class { constructor(cb: () => void) { observed = cb; } observe() {} disconnect() {} unobserve() {} } as never;
    try {
      const layoutRef = createRef<PanelLayoutHandle>();
      const view = render(<PanelLayoutHarness ref={layoutRef} hostTopInsetPx={0} filebarWidthPx={700} />);
      await waitFor(() => expect(layoutRef.current?.detailsRect.x).toBe(648));
      expect(layoutRef.current!.elementsRect.y).toBe(70);
      view.rerender(<PanelLayoutHarness ref={layoutRef} hostTopInsetPx={0} filebarWidthPx={300} />);
      await act(async () => { observed?.(); });
      expect(layoutRef.current!.elementsRect.y).toBe(70);
      view.unmount();
    } finally {
      globalThis.ResizeObserver = original;
    }
  });

  it('keeps a panel at the right edge there when the window narrows and widens again; one the user moved left stays', async () => {
    const { layoutRef, view } = await renderSettledLayout(0, 300);
    const resizeTo = async (width: number) => {
      canvasWidthPx = width;
      await act(async () => { window.dispatchEvent(new Event('resize')); });
    };
    await resizeTo(700);
    expect(layoutRef.current!.elementsRect.x).toBe(700 - 12 - 420);
    await resizeTo(1600);
    expect(layoutRef.current!.elementsRect.x).toBe(1600 - 12 - 420);
    await act(async () => { layoutRef.current!.setElementsRect((prev) => ({ ...prev, x: 0 })); });
    await resizeTo(900);
    expect(layoutRef.current!.elementsRect.x).toBe(0);
    await act(async () => {
      view.unmount();
    });
  });
});
