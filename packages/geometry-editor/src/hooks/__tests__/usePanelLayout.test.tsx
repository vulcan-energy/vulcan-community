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
  usePanelLayout,
  type PanelRect,
} from '../usePanelLayout';

const STAGE_SIZE = Object.freeze({ width: 1000, height: 800 });
const FILEBAR_HEIGHT_PX = 46;

type PanelLayoutHandle = ReturnType<typeof usePanelLayout>;

type PanelLayoutHarnessProps = Readonly<{
  hostTopInsetPx: number;
  filebarWidthPx?: number;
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
  function PanelLayoutHarness({ hostTopInsetPx, filebarWidthPx = 700 }, forwardedRef) {
    const containerRef = useRef<HTMLDivElement>(null);
    const layout = usePanelLayout(STAGE_SIZE, containerRef);

    const setCanvasRef = useCallback((canvas: HTMLDivElement | null) => {
      if (canvas === null) return;
      Object.defineProperty(canvas, 'getBoundingClientRect', {
        configurable: true,
        value: () => rect(STAGE_SIZE.width, STAGE_SIZE.height),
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

async function renderSettledLayout(hostTopInsetPx: number, filebarWidthPx?: number) {
  const layoutRef = createRef<PanelLayoutHandle>();
  const view = render(
    <PanelLayoutHarness
      ref={layoutRef}
      hostTopInsetPx={hostTopInsetPx}
      filebarWidthPx={filebarWidthPx}
    />,
  );
  const firstPaintElementsRect = layoutRef.current?.elementsRect;
  const firstPaintDetailsRect = layoutRef.current?.detailsRect;

  // Docked Details is positioned on a zero-delay callback. Waiting for its
  // right-aligned x coordinate also proves all mount-time layout work settled.
  await waitFor(() => {
    expect(layoutRef.current?.detailsRect.x).toBe(648);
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
  });

  it('opens the panels level with the File bar top when they start right of it', async () => {
    const { layoutRef, view } = await renderSettledLayout(0, 300);
    expectRect(layoutRef.current!.getElementsDefaultRect(), { x: 568, y: 12, width: 420, height: 200 });
    expectRect(layoutRef.current!.getDetailsDefaultRect(), { x: 648, y: 224, width: 340, height: 800 - 12 - 224 });
    view.unmount();
  });

  it.each([
    {
      composition: 'Community desktop',
      hostTopInsetPx: 0,
      panelTopPx: 70,
      // Elements and Details share the right column.
      detailsTopPx: 282,
    },
    {
      composition: 'Inset host desktop',
      hostTopInsetPx: 120,
      panelTopPx: 190,
      detailsTopPx: 402,
    },
    {
      composition: 'Inset host mobile',
      hostTopInsetPx: 160,
      panelTopPx: 230,
      // Details keeps its 360 px default height, so the canvas bottom clamps it up 2 px.
      detailsTopPx: 440,
      detailsHeightPx: 360,
    },
  ])(
    'uses one coherent fresh, reset and clamp layout for $composition',
    async ({
      hostTopInsetPx,
      panelTopPx,
      detailsTopPx,
      detailsHeightPx,
    }: {
      hostTopInsetPx: number;
      panelTopPx: number;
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
        height: 200,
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

  it('moves the former automatic left default to the right', async () => {
    window.localStorage.setItem(
      'vulcan.geometryCanvas.panels.v3.elements',
      JSON.stringify({ rect: { x: 0, y: 190, width: 420, height: 200 } }),
    );
    const { layoutRef, view } = await renderSettledLayout(120);
    expectRect(layoutRef.current!.elementsRect, { x: 568, y: 190, width: 420, height: 200 });
    expectRect(layoutRef.current!.detailsRect, { x: 648, y: 402, width: 340, height: 386 });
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
    expectRect(layoutRef.current!.elementsRect, { x: 568, y: 12, width: 420, height: 200 });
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
});
