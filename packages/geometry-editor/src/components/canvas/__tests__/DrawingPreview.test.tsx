// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DrawingPreview, type DrawingPreviewProps } from '../DrawingPreview';
import { getDrawModeTooltipText, getHoverHintText } from '../../../lib/drawModeTooltipPill';
import type { DrawMode } from '../../../hooks/useDrawingMode';
import type { ElementType } from '../../../geometry/types';

vi.mock('react-konva', () => {
  const Group = ({ children }: { children?: React.ReactNode }) => <div data-testid="konva-group">{children}</div>;
  const Line = ({ points, stroke }: { points?: number[]; stroke?: string }) => (
    <div data-testid="konva-line" data-points={JSON.stringify(points ?? [])} data-stroke={stroke ?? ''} />
  );
  const Circle = ({ fill }: { fill?: string }) => <div data-testid="konva-circle" data-fill={fill ?? ''} />;
  const Rect = ({ fill, x, y, width }: { fill?: string; x?: number; y?: number; width?: number }) => <div data-testid="konva-rect" data-fill={fill ?? ''} data-x={x} data-y={y} data-width={width} />;
  const Text = ({ text, fill }: { text?: string; fill?: string }) => (
    <div data-testid="konva-text" data-text={text ?? ''} data-fill={fill ?? ''} />
  );
  return { Group, Line, Circle, Rect, Text };
});

const sharedDrawingPalette = {
  guide: '#ddee63',
  guideFill: 'rgba(221, 238, 99, 0.14)',
  snap: '#1e90ff',
  snapText: '#ffffff',
  handleFill: '#ddee63',
  handleStroke: '#ffffff',
  tooltipBg: 'rgba(18, 31, 34, 0.9)',
  tooltipBorder: 'rgba(255, 255, 255, 0.14)',
  tooltipText: '#ffffff',
  tooltipShadow: 'rgba(0, 0, 0, 0.22)',
};

function previewProps(overrides: Partial<DrawingPreviewProps> = {}): DrawingPreviewProps {
  return {
    drawMode: 'line',
    drawPoints: [{ x: 1, y: 1 }],
    drawCursor: { x: 2, y: 2 },
    drawAngleSnapped: false,
    drawSnapTargetRef: { current: null },
    roomWalls: [],
    orthogonalRoomStart: null,
    orthogonalRoomEnd: null,
    scale: 10,
    panOffset: { x: 0, y: 0 },
    canvasCenter: { x: 0, y: 0 },
    drawElementType: 'BuildingElementOpaque',
    multiDrawModifierHeld: false,
    pvFootprintPreview: null,
    dormerDrawPreviewCutout: null,
    drawingTooltip: { visible: false, text: '', position: { x: 0, y: 0 } },
    segmentLengthPreview: { visible: false, text: '', position: { x: 0, y: 0 } },
    canvasPalette: sharedDrawingPalette,
    ...overrides,
  };
}

describe('DrawingPreview', () => {
  it('uses a shared canvas palette without resolving CSS variables during live render', () => {
    // DOM stubs: the render reads only these members of the style and the 2D context. The spy types
    // getContext by its last overload, so the stub takes that return type.
    const getComputedStyleSpy = vi.spyOn(window, 'getComputedStyle').mockImplementation(() => ({
      getPropertyValue: vi.fn(() => ''),
    }) as unknown as CSSStyleDeclaration);
    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      measureText: vi.fn(() => ({ width: 120 })),
      font: '',
    } as unknown as ReturnType<HTMLCanvasElement['getContext']>);

    try {
      render(<DrawingPreview {...previewProps()} />);

      expect(getComputedStyleSpy).not.toHaveBeenCalled();
    } finally {
      getComputedStyleSpy.mockRestore();
      getContextSpy.mockRestore();
    }
  });
});

describe('the pointer message', () => {
  const tooltipRect = (panel?: { x: number; y: number; width: number; height: number }) => {
    const view = render(<DrawingPreview {...previewProps({ drawMode: 'none' as DrawMode, drawPoints: [], drawCursor: null,
      drawingTooltip: { visible: true, text: "'Wall (W)' already holds a bay or conservatory: place it on another wall, or delete that part first.", position: { x: 760, y: 300 } },
      panels: panel ? [panel] : [] })} />);
    const rect = view.getAllByTestId('konva-rect').find((node) => node.getAttribute('data-fill') === sharedDrawingPalette.tooltipBg)!;
    const box = { x: Number(rect.getAttribute('data-x')), width: Number(rect.getAttribute('data-width')) };
    view.unmount();
    return box;
  };

  it('stays inside the canvas below the page header, for every caller', () => {
    const box = (position: { x: number; y: number }) => {
      const view = render(<DrawingPreview {...previewProps({ drawMode: 'none' as DrawMode, drawPoints: [], drawCursor: null,
        drawingTooltip: { visible: true, text: 'Nothing stands above East, so the room has no wall on that side. Set East to eaves, gable or half-hip.', position },
        visibleCanvas: { top: 120, width: 1000, height: 700 } })} />);
      const rect = view.getAllByTestId('konva-rect').find((node) => node.getAttribute('data-fill') === sharedDrawingPalette.tooltipBg)!;
      const out = ['x', 'y', 'width', 'height'].map((k) => Number(rect.getAttribute(`data-${k}`)));
      view.unmount();
      return out;
    };
    // At a fixed corner under the header: moved down below it.
    expect(box({ x: 40, y: 40 })[1]).toBe(120);
    // At the right and bottom edges: moved in.
    const [x, y, width, height] = box({ x: 990, y: 695 });
    expect(x + width).toBeLessThanOrEqual(1000);
    expect(y + height).toBeLessThanOrEqual(700);
  });

  // A bay refused at a wall near the top of the canvas: the message is under the File bar, below
  // the page header, where neither side of the pointer is clear of it. It goes below the bar.
  it('goes below a bar over the top of the canvas, inside the canvas', () => {
    const view = render(<DrawingPreview {...previewProps({ drawMode: 'none' as DrawMode, drawPoints: [], drawCursor: null,
      drawingTooltip: { visible: true, text: "'Wall (N)' is in the part of 'Wall (N)' the bay adjoins: move it or delete it first.", position: { x: 520, y: 140 } },
      panels: [{ x: 12, y: 132, width: 690, height: 46 }, { x: 1008, y: 132, width: 420, height: 384 }],
      visibleCanvas: { top: 120, width: 1440, height: 900 } })} />);
    const rect = view.getAllByTestId('konva-rect').find((node) => node.getAttribute('data-fill') === sharedDrawingPalette.tooltipBg)!;
    const [x, y, width] = ['x', 'y', 'width'].map((k) => Number(rect.getAttribute(`data-${k}`)));
    view.unmount();
    expect(y).toBeGreaterThanOrEqual(132 + 46);
    expect(x + width).toBeLessThanOrEqual(1008);
  });

  it('goes left of the pointer where it would run under a side panel', () => {
    expect(tooltipRect().x).toBe(760);
    const left = tooltipRect({ x: 848, y: 150, width: 420, height: 400 });
    expect(left.x + left.width).toBeLessThanOrEqual(760);
    // A panel above or below its line leaves it where it is.
    expect(tooltipRect({ x: 848, y: 500, width: 420, height: 100 }).x).toBe(760);
  });
});

describe('draw-mode pill', () => {
  const pill = (drawPoints: Array<{ x: number; y: number }>) => {
    const view = render(<DrawingPreview {...previewProps({
      drawMode: 'tb-plan-line', drawElementType: 'MechanicalVentilationDuctwork', drawPoints,
      drawCursor: { x: 0, y: 9.5 }, canvasCenter: { x: 400, y: 100 },
    })} />);
    const text = view.getAllByTestId('konva-text').map((node) => node.getAttribute('data-text')).find((t) => t?.startsWith('Place'));
    const y = Number(view.getAllByTestId('konva-rect').find((node) => node.getAttribute('data-fill') === sharedDrawingPalette.snap)?.getAttribute('data-y'));
    view.unmount();
    return { text, y };
  };

  it('offers Hold A only before the first point', () => {
    expect(pill([]).text).toBe('Place first point · Hold A for suggestions');
    expect(pill([{ x: 0, y: 0 }]).text).not.toContain('Hold A');
  });

  it('stays inside the canvas vertically', () => {
    // The cursor sits 5 px below the canvas top; unclamped, the pill would start above it.
    expect(pill([]).y).toBe(4);
  });
});

describe('tooltip copy', () => {
  const text = (mode: DrawMode, n: number, held: boolean, type: ElementType = 'BuildingElementOpaque') =>
    getDrawModeTooltipText(mode, Array(n).fill({ x: 0, y: 0 }), [], null, null, null, { current: null }, type, held);

  it('keeps the draw-mode strings', () => {
    expect(text('point', 0, false)).toBe('Place object (Alt/Option+Click for multi-draw)');
    expect(text('point', 0, true)).toBe('Place object + continue');
    expect(text('line', 1, false)).toBe('Place final point (Alt/Option+Click for multi-draw)');
    expect(text('line', 1, true)).toBe('Place end point + continue');
    expect(text('tb-plan-line', 1, false)).toBe('Place final point (Alt/Option+Click to keep drawing; L/V/S switches shape)');
    expect(text('tb-plan-line', 1, true)).toBe('Place end point + continue (L/V/S switches shape)');
    expect(text('tb-vertical-line', 0, false)).toBe('Place vertical run (Alt/Option+Click to keep drawing; L/V/S switches shape)');
    expect(text('tb-vertical-line', 0, true)).toBe('Place vertical run + continue (L/V/S switches shape)');
    expect(text('tb-vertical-line', 1, false)).toBe('Create vertical run from current point (Alt/Option+Click to keep drawing; L/V/S switches shape)');
    expect(text('tb-vertical-line', 1, true)).toBe('Create vertical run + continue (L/V/S switches shape)');
    expect(text('tb-slope-line', 1, false)).toBe('Place second point (Alt/Option+Click to keep drawing; L/V/S switches shape)');
    expect(text('tb-slope-line', 1, true)).toBe('Place end point + continue (L/V/S switches shape)');
  });

  it('adds the L-bend hint on the duct and pipe plan tool, which drop the shape-switch clause', () => {
    expect(text('tb-plan-line', 1, false, 'MechanicalVentilationDuctwork'))
      .toBe('Place final point (Alt/Option+Click to keep drawing) · Shift: L-bend');
    expect(
      getDrawModeTooltipText('tb-plan-line', [{ x: 0, y: 0 }], [], null, null, null, { current: null }, 'WaterPipework', true, true),
    ).toBe('Place end point + continue · F: next bend');
    expect(text('tb-plan-line', 1, false, 'ThermalBridgeLinear'))
      .toBe('Place final point (Alt/Option+Click to keep drawing; L/V/S switches shape)');
    expect(text('tb-slope-line', 1, false, 'WaterPipework')).toBe('Place second point (Alt/Option+Click to keep drawing)');
  });

  it('shows the conservatory keys for the next segment: C for a curve, then 2–9 for its facets', () => {
    const conservatory = (n: number, draft: { arc: boolean; arcEnd: unknown; facets: number } | null) =>
      getDrawModeTooltipText('conservatory', Array(n).fill({ x: 0, y: 0 }), [], null, null, null, { current: null }, 'BuildingElementOpaque', false, false, draft);
    const straight = { arc: false, arcEnd: null, facets: 5 };
    expect(conservatory(0, straight)).toBe('Click where it meets the wall');
    expect(conservatory(1, straight)).toBe('Click the next corner · C: curve');
    expect(conservatory(3, straight)).toBe('Click the next corner, or back on the wall to close · C: curve');
    expect(conservatory(2, { ...straight, arc: true })).toBe('Click the end of the curve · C: straight · 2–9: facets (5)');
    expect(conservatory(2, { arc: true, arcEnd: { x: 1, y: 1 }, facets: 7 })).toBe('Click a point on the curve · C: straight · 2–9: facets (7)');
  });

  it('shows the bay keys in the cursor hint: C names the shape it gives next, and a bow\'s facets are 3, 5, 7 or 9', () => {
    const bay = (n: number, draft: { shape: 'box' | 'canted' | 'bow'; facets: number }) =>
      getDrawModeTooltipText('bay', Array(n).fill({ x: 0, y: 0 }), [], null, null, null, { current: null }, 'BuildingElementOpaque', false, false, null, draft);
    expect(bay(0, { shape: 'box', facets: 5 })).toBe('Click where the opening starts · C: canted');
    expect(bay(1, { shape: 'canted', facets: 5 })).toBe('Click where the opening ends · C: bow');
    expect(bay(2, { shape: 'bow', facets: 7 })).toBe('Drag out, click to set the projection · C: box · 3, 5, 7, 9: facets (7)');
  });

  it('hover hints', () => {
    expect(getHoverHintText({ kind: 'rotate-grip', dragging: false })).toBe('Drag to rotate');
    expect(getHoverHintText({ kind: 'rotate-grip', dragging: true })).toBeNull();
    expect(getHoverHintText({ kind: 'vertex', dragging: false })).toBe('Drag to reshape · Shift: no snap');
    expect(getHoverHintText({ kind: 'vertex', dragging: true })).toBe('Shift: no snap');
    expect(getHoverHintText({ kind: 'body', dragging: false })).toBe('Drag to move');
    expect(getHoverHintText({ kind: 'body', dragging: false, connected: true })).toBe('Drag to move · Alt: move connected');
    expect(getHoverHintText({ kind: 'body', dragging: true, connected: true, altHeld: true })).toBe('Alt: move connected');
    expect(getHoverHintText({ kind: 'body', dragging: true, connected: true, altHeld: false })).toBeNull();
    expect(getHoverHintText({ kind: 'label-vertex', dragging: false })).toBe('Drag to reshape');
    expect(getHoverHintText({ kind: 'label-vertex', dragging: true })).toBeNull();
    // Near the selected shape's edge, the body's hint adds what S does; never mid-drag, never on a vertex.
    expect(getHoverHintText({ kind: 'body', dragging: false }, true)).toBe('Drag to move · S: add a point');
    expect(getHoverHintText({ kind: 'body', dragging: true, connected: true, altHeld: true }, true)).toBe('Alt: move connected');
    expect(getHoverHintText({ kind: 'vertex', dragging: false }, true)).toBe('Drag to reshape · Shift: no snap');
  });
});
