// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { BuildingElementOpaque, ContextShading, WetEmitter } from '../../geometry/types';
import { elementFixture } from './elementFixture';
import {
  ANNOTATION_PRIORITY,
  createAnnotationLayoutState,
  layoutCanvasAnnotations,
  panelObstacles,
  placeCanvasAnnotations,
  resolveAnnotationPaint,
  type CanvasAnnotation,
  getSmartLabelCandidates,
  getSmartLabelPillTexts,
  getSmartLabelWidth,
} from '../labelUtils';

describe('getSmartLabelPillTexts', () => {
  const shading = (extra: Partial<ContextShading>) => elementFixture({
    id: 'cs', name: 'Block', type: 'ContextShading', start_angle: 220, end_angle: 335, distance: 0.28, ...extra,
  });

  it('shows a Context Shading object whole: its range and one distance', () => {
    expect(getSmartLabelPillTexts(shading({}), { showLineDimensions: false })).toEqual(['220°-335°', '0.28m']);
  });

  it('shows a range when the parts differ in distance', () => {
    const parts = [
      { start_angle: 220, end_angle: 264, distance: 4.97 },
      { start_angle: 264, end_angle: 335, distance: 0.28 },
    ];
    expect(getSmartLabelPillTexts(shading({ parts }), { showLineDimensions: false })).toEqual(['220°-335°', '0.28–4.97m']);
  });

  it('shows one distance when every part has it', () => {
    const parts = [
      { start_angle: 10, end_angle: 40, distance: 2.7 },
      { start_angle: 40, end_angle: 70, distance: 2.7 },
    ];
    expect(getSmartLabelPillTexts(shading({ parts, start_angle: 10, end_angle: 70, distance: 2.7 }), { showLineDimensions: false }))
      .toEqual(['10°-70°', '2.70m']);
  });

  it('shows radiator unit count alongside line length', () => {
    const pills = getSmartLabelPillTexts(
      {
        id: 'rad-1',
        name: 'Radiator',
        type: 'WetEmitter',
        subcategory: 'radiator',
        unit_number: 3,
        parent_element: null,
        coordinates: [
          { x: 0, y: 0, z: 0 },
          { x: 2, y: 0, z: 0 },
        ],
      } satisfies WetEmitter,
      { showLineDimensions: false },
    );

    expect(pills).toEqual(['3 units', '2.0m']);
  });

  // As the converter reads it (`epc_products.rs` radiator_length, `builder.rs` effective_length): the length entered, then the
  // line drawn. A line still where Vulcan put it (`_default_coords`) is not drawn, and HEM:EPC uses its own length.
  it('shows the radiator length the run uses, and none while its line is not drawn', () => {
    const radiator = (extra_json: Record<string, unknown>, end = 1) => getSmartLabelPillTexts({
      id: 'r', name: 'Radiator', type: 'WetEmitter', subcategory: 'radiator', unit_number: 7, parent_element: null,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: end, y: 0, z: 0 }], extra_json,
    } satisfies WetEmitter, { showLineDimensions: false });
    const placed = { _default_coords: [[0, 0, 0], [1, 0, 0]] };
    expect(radiator(placed)).toEqual(['7 units']);
    expect(radiator({ ...placed, length: 0.6 })).toEqual(['7 units', '0.6m']);
    expect(radiator(placed, 1.4)).toEqual(['7 units', '1.4m']);
  });

  it('does not show a unit-count pill for underfloor heating', () => {
    const pills = getSmartLabelPillTexts(
      {
        id: 'ufh-1',
        name: 'UFH',
        type: 'WetEmitter',
        subcategory: 'ufh',
        unit_number: 3,
        area: 12,
        parent_element: null,
        coordinates: [
          { x: 0, y: 0, z: 0 },
          { x: 3, y: 0, z: 0 },
          { x: 3, y: 4, z: 0 },
        ],
      } satisfies WetEmitter,
      { showLineDimensions: false },
    );

    expect(pills).toEqual(['12.0m²']);
  });

  it('widens the label when the derived line dimension text grows', () => {
    const wall: BuildingElementOpaque = {
      id: 'label-width-line-dimensions',
      name: 'Wall',
      type: 'BuildingElementOpaque',
      parent_element: null,
      coordinates: [{ x: 0, y: 100, z: 0 }, { x: 10, y: 100, z: 0 }],
      width: 10, height: 2, area: 20,
    };

    expect(getSmartLabelWidth({ ...wall, height: 12345 }, false, true))
      .toBeGreaterThan(getSmartLabelWidth({ ...wall, height: 2 }, false, true));
  });
});

describe('canvas annotation layout', () => {
  const canvas = { width: 400, height: 300 };
  const rect = (x: number, y: number, width = 40, height = 20) => ({ x, y, width, height });
  const fixedChip = (x: number, y: number): CanvasAnnotation =>
    ({ key: `chip-${x}-${y}`, rect: rect(x, y), priority: ANNOTATION_PRIORITY.warning, movable: false, render: () => null });
  const label = (key: string, slots: ReturnType<typeof rect>[], priority: number = ANNOTATION_PRIORITY.label): CanvasAnnotation =>
    ({ key, rect: slots[0], candidates: slots, priority, movable: true, render: () => null });

  it('gives the contested slot to the higher priority item, whatever the input order', () => {
    const slots = [rect(100, 100), rect(100, 140)];
    const placements = placeCanvasAnnotations(
      [label('order-label', slots), label('order-selected', slots, ANNOTATION_PRIORITY.selected)],
      canvas,
    );
    expect(placements.get('order-selected')).toEqual({ dx: 0, dy: 0, hidden: false });
    expect(placements.get('order-label')).toEqual({ dx: 0, dy: 40, hidden: false });
  });

  it('keeps a selected label and its chips out of an open panel, and ignores a closed one', () => {
    const slots = [rect(300, 100, 80), rect(200, 100, 80)];
    const panel = { x: 320, y: 0, width: 80, height: 300 };
    const placed = (open: boolean) => placeCanvasAnnotations(
      [...panelObstacles([open && { key: 'elements', rect: panel }]), label('wall-label', slots, ANNOTATION_PRIORITY.selected)],
      canvas,
    ).get('wall-label');
    expect(placed(true)).toEqual({ dx: -100, dy: 0, hidden: false });
    expect(placed(false)).toEqual({ dx: 0, dy: 0, hidden: false });
  });

  it('hides a loser with no free slot, except a selected one, and reveals it on hover', () => {
    const items = [
      fixedChip(100, 100),
      label('loser-label', [rect(110, 105)]),
      label('loser-selected', [rect(120, 105)], ANNOTATION_PRIORITY.selected),
    ];
    const placements = placeCanvasAnnotations(items, canvas);
    expect(placements.get('loser-label')?.hidden).toBe(true);
    expect(placements.get('loser-selected')).toEqual({ dx: 0, dy: 0, hidden: false });
    expect(resolveAnnotationPaint(items, placements, null).map(({ item }) => item.key)).not.toContain('loser-label');
    expect(resolveAnnotationPaint(items, placements, 'loser-label').map(({ item }) => item.key)).toContain('loser-label');
  });

  it('places an item that a pan brings on canvas, and reuses the last pass while frozen', () => {
    const at = (panX: number) => [fixedChip(100 + panX, 100), label('pan-label', [rect(110 + panX, 105), rect(110 + panX, 140)])];
    // Off canvas: every slot fails the bounds check, so the item is left visible and unplaced.
    const state = createAnnotationLayoutState();
    expect(layoutCanvasAnnotations(state, at(1000), canvas).get('pan-label')).toEqual({ dx: 0, dy: 0, hidden: false });
    // Settled pan: a fresh pass moves it clear of the chip.
    expect(layoutCanvasAnnotations(state, at(0), canvas).get('pan-label')).toEqual({ dx: 0, dy: 35, hidden: false });
    // Mid-drag the previous pass is reused.
    expect(layoutCanvasAnnotations(state, at(1000), canvas, true).get('pan-label')).toEqual({ dx: 0, dy: 35, hidden: false });
  });

  it('keeps a loser visible while its element straddles the canvas edge, and hides it once wholly on canvas', () => {
    const edgeLabel = (ownerX: number): CanvasAnnotation => ({
      ...label('edge-label', [rect(110, 105)]),
      ownerBounds: rect(ownerX, 100, 60, 10),
    });
    expect(placeCanvasAnnotations([fixedChip(100, 100), edgeLabel(-30)], canvas).get('edge-label'))
      .toEqual({ dx: 0, dy: 0, hidden: false });
    expect(placeCanvasAnnotations([fixedChip(100, 100), edgeLabel(30)], canvas).get('edge-label')?.hidden).toBe(true);
  });

  it('forgets slots of items that left the scene', () => {
    const state = createAnnotationLayoutState();
    layoutCanvasAnnotations(state, [label('gone-label', [rect(10, 10)])], canvas);
    layoutCanvasAnnotations(state, [label('kept-label', [rect(10, 10)])], canvas);
    expect([...state.slots.keys()]).toEqual(['kept-label']);
  });

  it('draws a moved click-to-edit pill (and the hit rect it renders) at its placed slot', () => {
    const drawnAt: Array<{ x: number; y: number }> = [];
    const pill: CanvasAnnotation = {
      key: 'distance-pill',
      rect: rect(100, 100),
      priority: ANNOTATION_PRIORITY.selected,
      movable: true,
      render: (placed) => {
        drawnAt.push({ x: placed.x, y: placed.y });
        return null;
      },
    };
    const items = [fixedChip(100, 100), pill];
    for (const { item, rect: placed } of resolveAnnotationPaint(items, placeCanvasAnnotations(items, canvas), null)) {
      item.render?.(placed);
    }
    // The default nudges try straight up first: clear of the chip, still on canvas.
    expect(drawnAt).toEqual([{ x: 100, y: 76 }]);
  });
});

describe('getSmartLabelCandidates', () => {
  it('keeps every slot next to a diagonal element, never at an empty bounding-box corner', () => {
    const coords = [{ x: 0, y: 400 }, { x: 400, y: 0 }];
    const wall: BuildingElementOpaque = { id: 'diag', name: 'Diagonal', type: 'BuildingElementOpaque', parent_element: null, width: 565.69, height: 2.4, area: 1357.66,
      coordinates: coords.map((c) => ({ ...c, z: 0 })) };
    // Nearest distance from a slot rect to the element's vertices or centre.
    const anchors = [...coords, { x: 200, y: 200 }];
    const gap = (r: { x: number; y: number; width: number; height: number }) => Math.min(...anchors.map((p) =>
      Math.hypot(Math.max(r.x - p.x, 0, p.x - r.x - r.width), Math.max(r.y - p.y, 0, p.y - r.y - r.height))));

    for (const slot of getSmartLabelCandidates(wall, coords, false, false)) {
      expect(gap(slot)).toBeLessThanOrEqual(40);
    }
  });
});
