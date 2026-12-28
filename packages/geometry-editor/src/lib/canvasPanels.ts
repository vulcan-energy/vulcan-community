// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Text Vulcan draws on the canvas (the pointer's message, a roof's edge chips) stays where the user
// can read and click it: inside the canvas below the page header, and clear of every panel that
// floats over the canvas (the File bar, Draw bar, compass, Elements and details panels, notices).

import type { CanvasInsets } from '../../../geometry-editor-host/src/canvasPanelRegistry';
import { CANVAS_CONSTANTS } from './canvasConstants';
import { fitViewport } from './geometryTransform';
import type { RectBounds } from './labelUtils';

/** The part of the canvas no page header covers (canvas px): from `top` down, `width` by `height` in all. */
export type VisibleCanvas = { top: number; width: number; height: number };

/** The gap text keeps from the visible canvas's edges and from a panel. */
export const VISIBLE_EDGE_GAP = 8;

/** The panels over the canvas: every floating panel and notice in it. */
const PANEL_SELECTOR = '.glass-panel, .canvas-panel';

/**
 * The shown panels over the canvas `container` (the stage's element), in its px. The panels float
 * at the canvas root (`.geometry-canvas`), beside the stage.
 */
export function readCanvasPanels(container: HTMLElement | null): RectBounds[] {
  const root = container?.closest('.geometry-canvas');
  if (!container || !root) return [];
  const origin = container.getBoundingClientRect();
  return [...root.querySelectorAll<HTMLElement>(PANEL_SELECTOR)].flatMap((panel) => {
    const r = panel.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? [{ x: r.left - origin.left, y: r.top - origin.top, width: r.width, height: r.height }] : [];
  });
}

/**
 * Calls `onPanels` with the panels over the canvas (`readCanvasPanels`) now, and again each time one
 * is added, removed, moved, shown, hidden or resized, or the canvas is resized. It reads the panels
 * only then: an edit inside a panel or on the stage (a pointer move) reads nothing. Returns the stop.
 */
export function watchCanvasPanels(container: HTMLElement | null, onPanels: (panels: RectBounds[]) => void): () => void {
  const root = container?.closest('.geometry-canvas');
  if (!container || !root) return () => {};
  const read = () => onPanels(readCanvasPanels(container));
  // A panel's own size, and the canvas's: the panels anchored to its right or bottom edge move.
  const sized = new Set<Element>();
  const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read);
  const observe = () => {
    if (!resized) return;
    const now = new Set<Element>([root, container, ...root.querySelectorAll(PANEL_SELECTOR)]);
    for (const e of sized) if (!now.has(e)) { resized.unobserve(e); sized.delete(e); }
    for (const e of now) if (!sized.has(e)) { resized.observe(e); sized.add(e); }
  };
  // A panel added or removed, or a panel or the wrapper that places it (`react-rnd`) changed.
  const holdsPanel = (node: Node) => node instanceof Element && (node.matches(PANEL_SELECTOR) || node.querySelector(PANEL_SELECTOR) !== null);
  const mutated = new MutationObserver((records) => {
    if (!records.some((r) => (r.type === 'attributes' ? holdsPanel(r.target) : [...r.addedNodes, ...r.removedNodes].some(holdsPanel)))) return;
    observe();
    read();
  });
  mutated.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
  observe();
  read();
  return () => {
    mutated.disconnect();
    resized?.disconnect();
  };
}

/** Whether two boxes on screen overlap. */
export const overlaps = (a: RectBounds, b: RectBounds) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

/**
 * Where a box of text goes: at `box`, or at the first of `prefer` (a place beside the pointer), else
 * the nearest place beside a panel it would run under, inside `visible` and under no panel. With no
 * such place it stays at `box`, inside `visible`.
 */
export function clearOfPanels(
  box: RectBounds,
  panels: readonly RectBounds[],
  visible: VisibleCanvas | null,
  prefer: ReadonlyArray<{ x: number; y: number }> = [],
): { x: number; y: number } {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));
  const inside = (at: { x: number; y: number }) => (visible
    ? {
      x: clamp(at.x, VISIBLE_EDGE_GAP, visible.width - box.width - VISIBLE_EDGE_GAP),
      y: clamp(at.y, visible.top, visible.height - box.height - VISIBLE_EDGE_GAP),
    }
    : at);
  const free = (at: { x: number; y: number }) => !panels.some((p) => overlaps({ ...box, ...at }, p));
  const first = inside(box);
  if (free(first)) return first;
  for (const at of prefer.map(inside)) if (free(at)) return at;
  const g = VISIBLE_EDGE_GAP;
  const beside = panels.filter((p) => overlaps({ ...box, ...first }, p)).flatMap((p) => [
    { x: p.x - g - box.width, y: first.y },
    { x: p.x + p.width + g, y: first.y },
    { x: first.x, y: p.y - g - box.height },
    { x: first.x, y: p.y + p.height + g },
  ]).map(inside).filter(free);
  const far = (at: { x: number; y: number }) => Math.hypot(at.x - box.x, at.y - box.y);
  return beside.sort((a, b) => far(a) - far(b))[0] ?? first;
}

/**
 * The canvas's edges that `panels` cover (px), each panel counted on the side that costs the least of the canvas
 * (`size`), so a view framed clear of them shows all it frames.
 */
export function panelInsets(panels: readonly RectBounds[], size: { width: number; height: number }): CanvasInsets {
  const insets = { left: 0, right: 0, top: 0, bottom: 0 };
  for (const { x, y, width, height } of panels) {
    if (width === 0 || x + width <= 0 || x >= size.width || y + height <= 0 || y >= size.height) continue;
    const sides = { left: (x + width) / size.width, right: (size.width - x) / size.width, top: (y + height) / size.height, bottom: (size.height - y) / size.height };
    const side = (Object.keys(sides) as (keyof typeof sides)[]).reduce((a, b) => (sides[b] < sides[a] ? b : a));
    // A panel across half the canvas or more is not at an edge: framing round it would leave too little.
    if (sides[side] >= 0.5) continue;
    insets[side] = Math.max(insets[side], sides[side] * (side === 'left' || side === 'right' ? size.width : size.height));
  }
  return insets;
}

/** The zoom and pan that frame `points` (m) in the part of the canvas (`size`) that `insets` leave clear; null with no points. */
export function viewClearOf(insets: CanvasInsets, points: ReadonlyArray<{ x: number; y: number }>, size: { width: number; height: number }, maxScale: number) {
  const free = { width: Math.max(1, size.width - insets.left - insets.right), height: Math.max(1, size.height - insets.top - insets.bottom) };
  const view = fitViewport(points, free, { minScale: CANVAS_CONSTANTS.VIEW.MIN_SCALE, maxScale });
  return view && { scale: view.scale, panOffset: { x: view.panOffset.x + (insets.left - insets.right) / 2, y: view.panOffset.y + (insets.top - insets.bottom) / 2 } };
}
