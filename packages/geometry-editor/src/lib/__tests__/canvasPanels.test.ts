// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, describe, expect, it } from 'vitest';
import type { RectBounds } from '../labelUtils';
import { clearOfPanels, panelInsets, viewClearOf, watchCanvasPanels } from '../canvasPanels';
import { modelToCanvas2D } from '../geometryTransform';

/** An element whose box on screen is `rect` (jsdom lays nothing out). */
const boxed = (className: string, rect: RectBounds) => {
  const e = document.createElement('div');
  e.className = className;
  e.getBoundingClientRect = () => ({ ...rect, left: rect.x, top: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height, toJSON: () => rect }) as DOMRect;
  return e;
};
const settled = () => new Promise((done) => setTimeout(done, 0));

describe('watchCanvasPanels', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  it('places text clear of a panel added over the canvas, and again when the panel moves', async () => {
    const root = boxed('geometry-canvas', { x: 0, y: 0, width: 1280, height: 800 });
    const stage = boxed('stage', { x: 0, y: 0, width: 1280, height: 800 });
    root.append(stage);
    document.body.append(root);
    const reads: RectBounds[][] = [];
    const stop = watchCanvasPanels(stage, (panels) => reads.push(panels));
    // A 100 by 20 px message at (600, 300), with the canvas below a 120 px header.
    const text = { x: 600, y: 300, width: 100, height: 20 };
    const placed = () => clearOfPanels(text, reads.at(-1)!, { top: 120, width: 1280, height: 800 });
    expect(placed()).toEqual({ x: 600, y: 300 });

    // A panel opens over the message: the message goes to the nearest side of it, above.
    const panel = boxed('glass-panel', { x: 550, y: 250, width: 200, height: 200 });
    // A wrapper that places the panel, as `react-rnd` does.
    const wrapper = document.createElement('div');
    wrapper.append(panel);
    root.append(wrapper);
    await settled();
    expect(reads.at(-1)).toEqual([{ x: 550, y: 250, width: 200, height: 200 }]);
    expect(placed()).toEqual({ x: 600, y: 250 - 8 - 20 });

    // The wrapper moves the panel clear: the message goes back to its place.
    panel.getBoundingClientRect = boxed('', { x: 900, y: 250, width: 200, height: 200 }).getBoundingClientRect;
    wrapper.style.transform = 'translate(350px, 0)';
    await settled();
    expect(reads.at(-1)).toEqual([{ x: 900, y: 250, width: 200, height: 200 }]);
    expect(placed()).toEqual({ x: 600, y: 300 });

    // An edit on the stage or inside a panel (a pointer move, a hover) reads nothing.
    const count = reads.length;
    stage.style.cursor = 'pointer';
    panel.append(document.createElement('span'));
    await settled();
    expect(reads.length).toBe(count);

    // The panel closes.
    wrapper.remove();
    await settled();
    expect(reads.at(-1)).toEqual([]);
    stop();
  });
});

describe('the first view of a model', () => {
  /** The File bar, compass, Elements panel and Draw bar, where the editor puts them on a canvas of this size. */
  const panelsOn = (width: number, height: number) => [
    { x: 12, y: 132, width: 860, height: 46 }, { x: 12, y: 190, width: 116, height: 112 },
    { x: width - 432, y: 132, width: 420, height: 290 }, { x: 12, y: height - 70, width: 823, height: 46 },
  ];

  it('counts each panel on the side it costs the canvas least, and none across half of it', () => {
    const size = { width: 1440, height: 900 };
    expect(panelInsets(panelsOn(1440, 900), size)).toEqual({ left: 128, right: 432, top: 178, bottom: 70 });
    expect(panelInsets([{ x: 100, y: 100, width: 1200, height: 700 }], size)).toEqual({ left: 0, right: 0, top: 0, bottom: 0 });
    // A hidden panel, and one off the canvas.
    expect(panelInsets([{ x: 0, y: 0, width: 0, height: 0 }, { x: 1500, y: 0, width: 200, height: 900 }], size)).toEqual({ left: 0, right: 0, top: 0, bottom: 0 });
  });

  // A home over about 45 m across meets the zoom limit on the smallest screen. The fault as found: a home 12 m long opened at 50 px to the metre, with its end under the File bar.
  it.each([[1280, 720], [1440, 900], [1920, 1080]])('holds a home of any shape clear of the panels at %i x %i', (width, height) => {
    const size = { width, height };
    const insets = panelInsets(panelsOn(width, height), size);
    for (const [w, d] of [[4.4, 11.7], [6, 25], [25, 6], [8, 6], [30, 30], [1, 1]] as const) {
      for (const turn of [0, 30, 45, 90]) {
        const [c, s] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
        const corners = [[0, 0], [w, 0], [w, d], [0, d]].map(([x, y]) => ({ x: 100 + x! * c - y! * s, y: -40 + x! * s + y! * c }));
        const view = viewClearOf(insets, corners, size, 1)!;
        expect(view.scale).toBeLessThanOrEqual(1);
        for (const p of corners) {
          const { x, y } = modelToCanvas2D(p, { ...view, canvasCenter: { x: width / 2, y: height / 2 } });
          expect(x).toBeGreaterThan(insets.left);
          expect(x).toBeLessThan(width - insets.right);
          expect(y).toBeGreaterThan(insets.top);
          expect(y).toBeLessThan(height - insets.bottom);
        }
      }
    }
    expect(viewClearOf(insets, [], size, 1)).toBeNull();
  });
});
