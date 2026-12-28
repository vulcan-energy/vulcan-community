// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';

export type PanelRect = { x: number; y: number; width: number; height: number };
export type DetailsPanelMode = 'docked' | 'manual';
export type ActivePanel = 'elements' | 'details' | null;

const ELEMENTS_PANEL_STORAGE_KEY = 'vulcan.geometryCanvas.panels.v3.elements';
export const ELEMENTS_PANEL_MIN_W = 320;
export const ELEMENTS_PANEL_MIN_H = 140;
export const ELEMENTS_PANEL_DEFAULT_W = 420;
export const ELEMENTS_PANEL_DEFAULT_H = 200;

const DETAILS_PANEL_STORAGE_KEY = 'vulcan.geometryCanvas.panels.v3.details';
export const DETAILS_PANEL_MIN_W = 320;
export const DETAILS_PANEL_MIN_H = 240;
export const DETAILS_PANEL_DEFAULT_W = 340;
export const DETAILS_PANEL_DEFAULT_H = 360;
const GEOMETRY_CANVAS_PANEL_INSET_PX = 12;
// The Elements panel's People block: its label and top rule, then one zone-pill row per person.
const PEOPLE_LABEL_PX = 24;
const PEOPLE_ROW_PX = 29;

/** The height the People list adds to the Elements panel, over the height the user set. */
export const peopleListHeight = (people: number): number => (people > 0 ? PEOPLE_LABEL_PX + people * PEOPLE_ROW_PX : 0);

/** The Elements panel's tallest: 80% of the stage. */
export const elementsPanelMaxHeight = (stageHeight: number): number => Math.max(ELEMENTS_PANEL_MIN_H, Math.floor(stageHeight * 0.8));
// A one-line notice with its button.
const NOTICE_MIN_H = 64;
const DOCK_GAP_PX = 12;

export function getGeometryCanvasOverlaySafeTopPx(canvasEl: HTMLElement | null): number {
  if (!canvasEl) return GEOMETRY_CANVAS_PANEL_INSET_PX;

  const hostTopInset = Number.parseFloat(
    getComputedStyle(canvasEl).getPropertyValue('--geometry-canvas-host-top-inset'),
  );
  if (Number.isFinite(hostTopInset)) {
    return GEOMETRY_CANVAS_PANEL_INSET_PX + hostTopInset;
  }

  const filebar = canvasEl.querySelector('.overlay-filebar') as HTMLElement | null;
  if (filebar) {
    const topCss = parseFloat(getComputedStyle(filebar).top || '');
    if (Number.isFinite(topCss)) return topCss;
    const offsetTop = filebar.offsetTop;
    if (Number.isFinite(offsetTop) && offsetTop > 0) return offsetTop;
  }
  return GEOMETRY_CANVAS_PANEL_INSET_PX;
}

/**
 * Where panels open: under the File bar while it is at the top, so it never covers them. A panel
 * that starts right of the File bar (`x`) opens level with the bar's top.
 */
// Also the lowest a panel at `x` (and `width`) may sit: the clamps and a File bar resize re-check it,
// so a bar that grows into the panel's column (a long run result) pushes the panel under it.
function getGeometryCanvasPanelTopPx(canvasEl: HTMLElement | null, x?: number, width?: number): number {
  const safeTop = getGeometryCanvasOverlaySafeTopPx(canvasEl);
  const filebar = canvasEl?.querySelector('.overlay-filebar') as HTMLElement | null;
  if (!filebar || filebar.offsetHeight <= 0 || filebar.offsetTop > safeTop + 1) return safeTop;
  if (x !== undefined && x >= filebar.offsetLeft + filebar.offsetWidth + DOCK_GAP_PX) return safeTop;
  if (x !== undefined && width !== undefined && x + width <= filebar.offsetLeft) return safeTop;
  return safeTop + filebar.offsetHeight + DOCK_GAP_PX;
}

export function usePanelLayout(
  stageSize: { width: number; height: number },
  containerRef: React.RefObject<HTMLDivElement | null>,
  /** What the Elements panel adds to its stored height as drawn (`peopleListHeight`). */
  elementsExtraHeight = 0,
) {
  const getCanvasEl = useCallback(() => {
    return (containerRef.current?.closest('.geometry-canvas') as HTMLElement | null) ?? null;
  }, [containerRef]);

  const clampElementsRectToCanvas = useCallback(
    (rect: PanelRect): PanelRect => {
      const canvasEl = getCanvasEl();
      if (!canvasEl) {
        const w = Math.max(ELEMENTS_PANEL_MIN_W, Math.min(rect.width, Math.max(ELEMENTS_PANEL_MIN_W, stageSize.width)));
        const h = Math.max(ELEMENTS_PANEL_MIN_H, Math.min(rect.height, Math.max(ELEMENTS_PANEL_MIN_H, stageSize.height)));
        const safeTop = GEOMETRY_CANVAS_PANEL_INSET_PX;
        const x = Math.max(0, Math.min(rect.x, stageSize.width - w));
        const y = Math.max(safeTop, Math.min(rect.y, stageSize.height - h));
        return { x, y, width: w, height: h };
      }
      const canvasRect = canvasEl.getBoundingClientRect();
      const w = Math.max(ELEMENTS_PANEL_MIN_W, Math.min(rect.width, Math.max(ELEMENTS_PANEL_MIN_W, canvasRect.width)));
      const h = Math.max(ELEMENTS_PANEL_MIN_H, Math.min(rect.height, Math.max(ELEMENTS_PANEL_MIN_H, canvasRect.height)));
      const x = Math.max(0, Math.min(rect.x, canvasRect.width - w));
      const y = Math.max(getGeometryCanvasPanelTopPx(canvasEl, x, w), Math.min(rect.y, canvasRect.height - h));
      return { x, y, width: w, height: h };
    },
    [getCanvasEl, stageSize.width, stageSize.height]
  );

  const clampRectToCanvas = useCallback(
    (rect: PanelRect): PanelRect => {
      const canvasEl = getCanvasEl();
      if (!canvasEl) {
        const w = Math.max(DETAILS_PANEL_MIN_W, Math.min(rect.width, Math.max(DETAILS_PANEL_MIN_W, stageSize.width)));
        const h = Math.max(DETAILS_PANEL_MIN_H, Math.min(rect.height, Math.max(DETAILS_PANEL_MIN_H, stageSize.height)));
        const safeTop = GEOMETRY_CANVAS_PANEL_INSET_PX;
        const x = Math.max(0, Math.min(rect.x, stageSize.width - w));
        const y = Math.max(safeTop, Math.min(rect.y, stageSize.height - h));
        return { x, y, width: w, height: h };
      }
      const canvasRect = canvasEl.getBoundingClientRect();
      const w = Math.max(DETAILS_PANEL_MIN_W, Math.min(rect.width, Math.max(DETAILS_PANEL_MIN_W, canvasRect.width)));
      const h = Math.max(DETAILS_PANEL_MIN_H, Math.min(rect.height, Math.max(DETAILS_PANEL_MIN_H, canvasRect.height)));
      const x = Math.max(0, Math.min(rect.x, canvasRect.width - w));
      const y = Math.max(getGeometryCanvasPanelTopPx(canvasEl, x, w), Math.min(rect.y, canvasRect.height - h));
      return { x, y, width: w, height: h };
    },
    [getCanvasEl, stageSize.width, stageSize.height]
  );

  const getElementsDefaultRect = useCallback((): PanelRect => {
    const canvasEl = getCanvasEl();
    const canvasRect = canvasEl?.getBoundingClientRect();
    const w = ELEMENTS_PANEL_DEFAULT_W;
    const x = Math.max(
      0,
      (canvasRect?.width ?? stageSize.width) - GEOMETRY_CANVAS_PANEL_INSET_PX - w,
    );
    const y = getGeometryCanvasPanelTopPx(canvasEl, x);
    // The room down the right column that leaves Details 60% of the column, at least its default height (its minimum
    // only in a window too short for that), and the People list its rows. Never under the panel's own default, nor
    // over its tallest.
    const canvasHeight = canvasRect?.height ?? stageSize.height;
    const column = canvasHeight - y - GEOMETRY_CANVAS_PANEL_INSET_PX;
    const details = Math.max(DETAILS_PANEL_DEFAULT_H, Math.round(column * 0.6));
    const room = column - DOCK_GAP_PX - details - elementsExtraHeight;
    const h = Math.min(elementsPanelMaxHeight(canvasHeight), Math.max(ELEMENTS_PANEL_DEFAULT_H, room));
    return clampElementsRectToCanvas({ x, y, width: w, height: h });
  }, [clampElementsRectToCanvas, getCanvasEl, stageSize.width, stageSize.height, elementsExtraHeight]);

  // Docked Details sits in the right column and runs to the canvas bottom: under the
  // Elements panel when that panel shares the column, otherwise from the panel top.
  const getDockedDetailsRect = useCallback((elements: PanelRect, width: number): PanelRect => {
    const canvasEl = getCanvasEl();
    const canvasRect = canvasEl?.getBoundingClientRect();
    const canvasWidth = canvasRect?.width ?? stageSize.width;
    const canvasHeight = canvasRect?.height ?? stageSize.height;
    const rightX = Math.max(0, canvasWidth - GEOMETRY_CANVAS_PANEL_INSET_PX - width);
    const sharesColumn = elements.x + elements.width > rightX && elements.x < rightX + width;
    const below = elements.y + elements.height + DOCK_GAP_PX;
    // Under the Elements panel only while that leaves room for the panel's minimum height; else beside it,
    // on its left, so the two never overlap (a window too narrow for that keeps the right-hand column).
    const fitsBelow = canvasHeight - GEOMETRY_CANVAS_PANEL_INSET_PX - below >= DETAILS_PANEL_MIN_H;
    const leftOfElements = elements.x - DOCK_GAP_PX - width;
    const beside = sharesColumn && !fitsBelow && leftOfElements >= 0;
    const x = beside ? leftOfElements : rightX;
    const y = sharesColumn && !beside && fitsBelow
      ? below
      : getGeometryCanvasPanelTopPx(canvasEl, x);
    // The room down to the canvas bottom: a taller default would push it up over the Elements panel.
    const height = Math.max(DETAILS_PANEL_MIN_H, canvasHeight - GEOMETRY_CANVAS_PANEL_INSET_PX - y);
    return clampRectToCanvas({ x, y, width, height });
  }, [clampRectToCanvas, getCanvasEl, stageSize.width, stageSize.height]);

  const loadDetailsPanelState = useCallback((): { mode: DetailsPanelMode; rect: PanelRect } | null => {
    try {
      if (typeof window === 'undefined') return null;
      const raw = window.localStorage.getItem(DETAILS_PANEL_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      const mode: DetailsPanelMode = parsed?.mode === 'manual' ? 'manual' : 'docked';
      const rectRaw = parsed?.rect ?? parsed;
      const rect: PanelRect = {
        x: Number(rectRaw?.x ?? 0),
        y: Number(rectRaw?.y ?? 0),
        width: Number(rectRaw?.width ?? DETAILS_PANEL_DEFAULT_W),
        height: Number(rectRaw?.height ?? DETAILS_PANEL_DEFAULT_H)
      };
      return { mode, rect };
    } catch {
      return null;
    }
  }, []);

  // A stored rect is one the user placed (moved or resized); until then the panel takes the default for the window.
  const loadElementsPanelState = useCallback((): { rect: PanelRect } | null => {
    try {
      if (typeof window === 'undefined') return null;
      const raw = window.localStorage.getItem(ELEMENTS_PANEL_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      const rectRaw = parsed?.rect ?? parsed;
      const rect: PanelRect = {
        x: Number(rectRaw?.x ?? 0),
        y: Number(rectRaw?.y ?? 0),
        width: Number(rectRaw?.width ?? ELEMENTS_PANEL_DEFAULT_W),
        height: Number(rectRaw?.height ?? ELEMENTS_PANEL_DEFAULT_H)
      };
      return { rect };
    } catch {
      return null;
    }
  }, []);

  const [initialDetailsPanelState] = useState(loadDetailsPanelState);
  const [initialElementsPanelState] = useState(loadElementsPanelState);
  const [detailsMode, setDetailsMode] = useState<DetailsPanelMode>(
    () => initialDetailsPanelState?.mode ?? 'docked',
  );
  const [detailsRect, setDetailsRect] = useState<PanelRect>(() =>
    initialDetailsPanelState?.rect ?? {
      x: 0,
      y: GEOMETRY_CANVAS_PANEL_INSET_PX,
      width: DETAILS_PANEL_DEFAULT_W,
      height: DETAILS_PANEL_DEFAULT_H,
    }
  );
  const [elementsRect, setElementsRect] = useState<PanelRect>(() =>
    initialElementsPanelState?.rect ?? {
      x: 0,
      y: GEOMETRY_CANVAS_PANEL_INSET_PX,
      width: ELEMENTS_PANEL_DEFAULT_W,
      height: ELEMENTS_PANEL_DEFAULT_H,
    }
  );
  const [elementsPlaced, setElementsPlaced] = useState(false);
  /** The user moved or resized the Elements panel: it keeps that place and size. */
  const placeElementsRect = useCallback((rect: PanelRect | ((prev: PanelRect) => PanelRect)) => {
    setElementsPlaced(true);
    setElementsRect(rect);
  }, []);
  const [panelLayoutReady, setPanelLayoutReady] = useState(false);
  // The Elements panel as drawn: Details docks under it and the notice goes under it.
  const shownOf = useCallback((rect: PanelRect): PanelRect => ({
    ...rect,
    height: Math.min(elementsPanelMaxHeight(stageSize.height), rect.height + elementsExtraHeight),
  }), [elementsExtraHeight, stageSize.height]);
  const shownElementsRect = useMemo(() => shownOf(elementsRect), [elementsRect, shownOf]);
  const [activePanel, setActivePanel] = useState<ActivePanel>(null);

  const getDetailsDefaultRect = useCallback(
    (): PanelRect => getDockedDetailsRect(shownElementsRect, DETAILS_PANEL_DEFAULT_W),
    [shownElementsRect, getDockedDetailsRect],
  );

  // One-time cleanup: remove older saved panel layouts
  useEffect(() => {
    try {
      if (typeof window === 'undefined') return;
      window.localStorage.removeItem('vulcan.geometryCanvas.panels.v1.elements');
      window.localStorage.removeItem('vulcan.geometryCanvas.panels.v1.details');
      window.localStorage.removeItem('vulcan.geometryCanvas.panels.v2.elements');
      window.localStorage.removeItem('vulcan.geometryCanvas.panels.v2.details');
    } catch { /* swallow: best-effort */ }
  }, []);

  // A File bar that grows or shrinks (a run result appears) re-clamps the panels (the layout effect below) against it.
  const [fileBarSize, setFileBarSize] = useState('');
  useEffect(() => {
    if (!panelLayoutReady || typeof ResizeObserver === 'undefined') return;
    const filebar = getCanvasEl()?.querySelector('.overlay-filebar');
    if (!filebar) return;
    const observer = new ResizeObserver(() => {
      setFileBarSize(`${(filebar as HTMLElement).offsetWidth}x${(filebar as HTMLElement).offsetHeight}`);
    });
    observer.observe(filebar);
    return () => observer.disconnect();
  }, [getCanvasEl, panelLayoutReady]);

  // The canvas width the panels were last laid out for: a panel at its right edge stays there when the width changes.
  const laidOutWidthRef = useRef<number | null>(null);
  const retakeKeyRef = useRef<string | null>(null);

  // Resolve the first layout only after the portalled canvas and its composition
  // inset exist. Stored layouts are preserved and clamped; fresh layouts start
  // at exactly the same rects used by double-click reset.
  useLayoutEffect(() => {
    const initializeOrClampPanels = () => {
      const canvasEl = getCanvasEl();
      if (!canvasEl) return;
      const { width, height } = canvasEl.getBoundingClientRect();
      // The panel takes the default again only for a new window size or People count, not a File bar change: a bar
      // that grows over the column pushes the panel under it (the clamp), and its "Checking…" must not move it back.
      const retakeKey = `${width}x${height}|${elementsExtraHeight}`;
      const retake = retakeKeyRef.current !== retakeKey;
      const before = laidOutWidthRef.current;
      laidOutWidthRef.current = width;

      if (!panelLayoutReady) {
        // Released code saved every layout, the automatic one too, at the 200 px default height: a saved rect at that
        // size under or level with the File bar, at any x, was not placed by the user (a drag only sideways is lost,
        // and is redone). Any other saved rect is kept.
        const saved = initialElementsPanelState?.rect;
        const fresh = getElementsDefaultRect();
        const near = (a: number, b: number) => Math.abs(a - b) <= 2;
        const placed = !!saved && !((near(saved.y, getGeometryCanvasPanelTopPx(getCanvasEl())) || near(saved.y, fresh.y))
          && near(saved.width, ELEMENTS_PANEL_DEFAULT_W) && near(saved.height, ELEMENTS_PANEL_DEFAULT_H));
        const elements = saved && placed ? clampElementsRectToCanvas(saved) : fresh;
        setElementsPlaced(placed);
        retakeKeyRef.current = retakeKey;
        setElementsRect(elements);
        setDetailsRect(
          initialDetailsPanelState === null
            ? getDockedDetailsRect(shownOf(elements), DETAILS_PANEL_DEFAULT_W)
            : clampRectToCanvas(initialDetailsPanelState.rect),
        );
        setPanelLayoutReady(true);
        return;
      }

      // A panel at the right edge (the default place, or pushed there by a narrower window) keeps to it: a clamp alone
      // kept its left offset, so a window that narrowed and widened again left it over the middle of the model.
      const keepRight = (rect: PanelRect): PanelRect => (before !== null && width !== before
        && rect.x + rect.width >= before - GEOMETRY_CANVAS_PANEL_INSET_PX - 2
        ? { ...rect, x: width - GEOMETRY_CANVAS_PANEL_INSET_PX - rect.width } : rect);
      // A panel the user has not placed takes the default for the window as it is now: Details keeps its 360 px.
      retakeKeyRef.current = retakeKey;
      setElementsRect((prev) => (!elementsPlaced && retake ? getElementsDefaultRect() : clampElementsRectToCanvas(keepRight(prev))));
      if (detailsMode === 'manual') {
        setDetailsRect((prev) => clampRectToCanvas(keepRight(prev)));
      }
    };

    initializeOrClampPanels();
    window.addEventListener('resize', initializeOrClampPanels);
    return () => window.removeEventListener('resize', initializeOrClampPanels);
  }, [
    clampElementsRectToCanvas,
    clampRectToCanvas,
    detailsMode,
    elementsExtraHeight,
    elementsPlaced,
    fileBarSize,
    getCanvasEl,
    getDockedDetailsRect,
    getElementsDefaultRect,
    shownOf,
    initialDetailsPanelState,
    initialElementsPanelState,
    panelLayoutReady,
  ]);

  // Docked Details follows the Elements panel and the canvas size until it is moved or resized.
  useEffect(() => {
    if (!panelLayoutReady || detailsMode !== 'docked') return;

    const updateDockedPosition = () => {
      if (!getCanvasEl()) return;
      const docked = getDockedDetailsRect(shownElementsRect, detailsRect.width);
      setDetailsRect((prev) => {
        if (
          Math.abs(prev.x - docked.x) < 0.5 &&
          Math.abs(prev.y - docked.y) < 0.5 &&
          Math.abs(prev.width - docked.width) < 0.5 &&
          Math.abs(prev.height - docked.height) < 0.5
        )
          return prev;
        return docked;
      });
    };

    const timeoutId = window.setTimeout(updateDockedPosition, 0);
    window.addEventListener('resize', updateDockedPosition);

    return () => {
      window.clearTimeout(timeoutId);
      window.removeEventListener('resize', updateDockedPosition);
    };
  }, [
    detailsMode,
    detailsRect.width,
    shownElementsRect,
    fileBarSize,
    getDockedDetailsRect,
    getCanvasEl,
    panelLayoutReady,
  ]);

  // Persist Details panel state
  useEffect(() => {
    if (!panelLayoutReady) return;
    try {
      if (typeof window === 'undefined') return;
      window.localStorage.setItem(
        DETAILS_PANEL_STORAGE_KEY,
        JSON.stringify({ mode: detailsMode, rect: detailsRect })
      );
    } catch { /* swallow: best-effort */ }
  }, [detailsMode, detailsRect, panelLayoutReady]);

  // Persist Elements panel state
  useEffect(() => {
    if (!panelLayoutReady) return;
    try {
      if (typeof window === 'undefined') return;
      if (elementsPlaced) window.localStorage.setItem(ELEMENTS_PANEL_STORAGE_KEY, JSON.stringify({ rect: elementsRect }));
      else window.localStorage.removeItem(ELEMENTS_PANEL_STORAGE_KEY);
    } catch { /* swallow: best-effort */ }
  }, [elementsRect, elementsPlaced, panelLayoutReady]);

  // The canvas's notice stands in the editor's place (`UndoToast`). Docked, it goes under the Elements
  // panel wherever a notice fits there, even when the editor itself has no room and starts higher.
  const elementsBottom = shownElementsRect.y + shownElementsRect.height + DOCK_GAP_PX;
  const noticeUnderElements = detailsMode === 'docked'
    && elementsBottom > detailsRect.y
    && elementsRect.x < detailsRect.x + detailsRect.width && elementsRect.x + elementsRect.width > detailsRect.x
    && stageSize.height - GEOMETRY_CANVAS_PANEL_INSET_PX - elementsBottom >= NOTICE_MIN_H;
  const noticeY = noticeUnderElements ? elementsBottom : detailsRect.y;
  // Its height is the most it may take: the room down to the canvas's bottom inset.
  // Never under the Elements panel (the panel is drawn over it): when it would overlap, it stands on the panel's left.
  const overlapsElements = detailsRect.x < elementsRect.x + elementsRect.width && detailsRect.x + detailsRect.width > elementsRect.x
    && noticeY < elementsRect.y + elementsRect.height && stageSize.height > elementsRect.y;
  const leftOfElements = elementsRect.x - DOCK_GAP_PX - detailsRect.width;
  const noticeX = overlapsElements && leftOfElements >= 0 ? leftOfElements : detailsRect.x;
  const noticeTop = overlapsElements && leftOfElements >= 0 ? Math.min(noticeY, elementsRect.y) : noticeY;
  const noticeRect = { x: noticeX, y: noticeTop, width: detailsRect.width, height: stageSize.height - GEOMETRY_CANVAS_PANEL_INSET_PX - noticeTop };

  /** Double-click on the handle: the panel takes the default again and follows the window. */
  const resetElementsRect = useCallback(() => {
    setElementsPlaced(false);
    setElementsRect(getElementsDefaultRect());
  }, [getElementsDefaultRect]);

  return {
    detailsMode,
    setDetailsMode,
    noticeRect,
    detailsRect,
    setDetailsRect,
    elementsRect,
    setElementsRect: placeElementsRect,
    resetElementsRect,
    activePanel,
    setActivePanel,
    clampElementsRectToCanvas,
    getElementsDefaultRect,
    clampRectToCanvas,
    getDetailsDefaultRect,
  };
}
