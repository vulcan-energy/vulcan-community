// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { withEffectiveStoreyHeights } from '../zoneDerivation';
import type { StackFloor } from '../elementCanvasFloor';
import { describe, expect, it, vi } from 'vitest';
import type { Element, MechanicalVentilationDuctwork } from '../../geometry/types';
import { elementFixture, type ElementFixtureFields } from './elementFixture';
import { createGeometryStore } from '../../stores/geometryStore';
import { getServiceLineLengthFromCoordinates as lengthOf } from '../serviceLineDrawModes';
import { getHoverHintText } from '../drawModeTooltipPill';
import {
  applyAngleSnapIfClose,
  buildGeometrySnapCache,
  buildGeometrySnapCacheFromTargets,
  constrainPointOrthogonally,
  findClosestSnapCorner,
  findConnectedDragNeighbours,
  findConnectedElementsAtVertex,
  getNearbySnapWallSegments,
  type SnapWallSegmentTarget,
  planConnectedDrag,
  resolveOpeningSegmentParentFromCache,
  DOOR_HOST_TYPES,
  DOOR_OFF_WALL_MESSAGE,
  doorOffWallMessage,
  openingHostTypes,
  windowWallRefusal, windowWallRefusalAt,
  resolveDrawSnapPoint,
  getExactSnappedVertices,
  getWallSupportedSnappedVertices,
  planOrthogonalBend,
  placedDrawPoint,
  planServiceLineEndpointWelds,
  planServiceLineTeeSplits,
  pointsConnected,
  projectSegmentOntoParent,
  serviceNetworkSegmentFilter,
  snapCornerToOtherCornersFromCache,
  snapsAcrossStoreys,
  snapSubject,
  type SnapSubject,
} from '../snapUtils';

const elementsFixture = (byId: Record<string, ElementFixtureFields>): Record<string, Element> =>
  Object.fromEntries(Object.entries(byId).map(([id, fields]) => [id, elementFixture(fields)]));

describe('projectSegmentOntoParent', () => {
  const wall = [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }];
  it('keeps an opening dragged towards a wall end on the wall, not only its middle', () => {
    // A 1.05 m door dragged so its middle is 0.29 m from the wall's start: it slides to the end.
    const door = [{ x: -0.234, y: 0.1, z: 0 }, { x: 0.816, y: 0.1, z: 0 }];
    const [a, b] = projectSegmentOntoParent(door, wall);
    expect([a.x, a.y, b.x, b.y].map((v) => Number(v.toFixed(6)))).toEqual([0, 0, 1.05, 0]);
  });
  it('slides a window made wider on its wall along it, so it stays on the wall', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const { addZone, addElement } = store.getState();
    addZone({ name: 'Living', floorArea: 25, height: 2.4, volume: 60 });
    const zoneId = store.getState().zones[0]!.id;
    addElement({ name: 'Wall 1', type: 'BuildingElementOpaque', zoneId, width: 4, height: 2.4, pitch: 90, orientation360: 180, base_height: 0,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }] } as never);
    addElement({ name: 'Window 1', type: 'BuildingElementTransparent', zoneId, width: 1, height: 1.2, pitch: 90, orientation360: 180,
      base_height: 0.8, parent_element: 'Wall 1', coordinates: [{ x: 2.9, y: 0, z: 0 }, { x: 3.9, y: 0, z: 0 }] } as never);
    const id = store.getState().elementIds.find((i) => store.getState().elementsById[i]!.name === 'Window 1')!;
    store.getState().updateElement(id, { width: 1.5 } as never);
    expect(store.getState().elementsById[id]!.coordinates.map((p) => Number(p.x.toFixed(6)))).toEqual([2.5, 4]);
  });
  it('keeps the middle of an opening wider than the wall on the wall', () => {
    const wide = [{ x: 3, y: 0, z: 0 }, { x: 8, y: 0, z: 0 }];
    expect(projectSegmentOntoParent(wide, wall).map((p) => p.x)).toEqual([1.5, 6.5]);
  });
});

describe('constrainPointOrthogonally', () => {
  it('locks horizontally when horizontal travel dominates', () => {
    expect(
      constrainPointOrthogonally({ x: 4, y: 3 }, { x: 1, y: 1 }),
    ).toEqual({
      point: { x: 4, y: 1 },
      snapped: true,
    });
  });

  it('locks vertically when vertical travel dominates', () => {
    expect(
      constrainPointOrthogonally({ x: 3, y: 7 }, { x: 1, y: 1 }),
    ).toEqual({
      point: { x: 1, y: 7 },
      snapped: true,
    });
  });
});

describe('planOrthogonalBend', () => {
  it('cycles L, flipped L and a dog-leg along the larger move, and stays straight on-axis', () => {
    const start = { x: 0, y: 0 };
    expect(planOrthogonalBend(start, { x: 4, y: 1 }, 2, 'L')).toEqual([{ x: 4, y: 0 }]);
    expect(planOrthogonalBend(start, { x: 4, y: 1 }, 2, 'flipped-L')).toEqual([{ x: 0, y: 1 }]);
    expect(planOrthogonalBend(start, { x: 4, y: 1 }, 2, 'dog-leg')).toEqual([{ x: 2, y: 0 }, { x: 2, y: 1 }]);
    expect(planOrthogonalBend(start, { x: 1, y: -3 }, 2, 'L')).toEqual([{ x: 0, y: -3 }]);
    expect(planOrthogonalBend(start, { x: 4, y: 0.05 }, 2, 'dog-leg')).toBeNull();
    // A jog that rounds onto an end would commit a zero-length leg, so the dog-leg draws as the L.
    expect(planOrthogonalBend(start, { x: 0.01, y: 0.01 }, 2, 'dog-leg')).toEqual([{ x: 0.01, y: 0 }]);
    // Off-grid ends: a jog within 1 cm of an end would commit a mm sliver leg, so this too is the L.
    expect(planOrthogonalBend({ x: 1.234567, y: 2 }, { x: 1.25, y: 2.01 }, 2, 'dog-leg')).toEqual([{ x: 1.25, y: 2 }]);
  });
});

describe('planServiceLineTeeSplits', () => {
  const line = (id: string, z0: number, z1: number) =>
    ({ id, type: 'WaterPipework', pipework_type: 'primary', coordinates: [{ x: 0, y: 0, z: z0 }, { x: 4, y: 0, z: z1 }] }) as unknown as Element;
  const anyPipe = (el: Element) => el.type === 'WaterPipework';

  it('tees in plan at the segment z there, and lands near an end instead of leaving a stub', () => {
    const byId = { sloped: line('sloped', 2, 3) };
    const [tee] = planServiceLineTeeSplits(byId, anyPipe, [{ x: 1, y: 0.004, z: 0.5 }]);
    expect(tee!.point).toEqual({ x: 1, y: 0, z: 2.25 });
    expect([tee!.head![1], tee!.tail![0]]).toEqual([tee!.point, tee!.point]);
    const [nearEnd] = planServiceLineTeeSplits(byId, anyPipe, [{ x: 3.97, y: 0, z: 0.5 }]);
    expect(nearEnd).toEqual({ endIndex: 0, elementId: 'sloped', point: { x: 4, y: 0, z: 3 } });
  });

  it('keeps each network rule', () => {
    const el = (props: Record<string, unknown>) =>
      ({ type: 'MechanicalVentilationDuctwork', duct_type: 'supply', parent_element: 'MVHR', coordinates: [{}, {}], ...props }) as unknown as Element;
    const isDuct = serviceNetworkSegmentFilter({ type: 'MechanicalVentilationDuctwork', parent_element: 'MVHR', duct_type: 'supply' })!;
    const isPipe = serviceNetworkSegmentFilter({ type: 'WaterPipework', pipework_type: 'primary' })!;
    expect(isDuct(el({}))).toBe(true);
    expect(isDuct(el({ duct_type: 'extract' }))).toBe(false);
    expect(isDuct(el({ parent_element: 'Other' }))).toBe(false);
    expect(isDuct(el({ parent_element: null }))).toBe(false);
    expect(isDuct(el({ type: 'WaterPipework', pipework_type: 'primary' }))).toBe(false);
    expect(isDuct(el({ type: 'BuildingElementOpaque' }))).toBe(false);
    expect(isPipe(el({ type: 'WaterPipework', pipework_type: 'primary' }))).toBe(true);
    expect(isPipe(el({ type: 'WaterPipework', pipework_type: 'distribution' }))).toBe(false);
    expect(isPipe(el({}))).toBe(false);
    expect(serviceNetworkSegmentFilter({ type: 'MechanicalVentilationDuctwork', duct_type: 'supply' })).toBeUndefined();
  });

  it('splits a same-network duct at a mid-leg tee, applied with the branch in one history step', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const duct = (name: string, duct_type: 'supply' | 'extract') => ({
      type: 'MechanicalVentilationDuctwork' as const,
      name,
      duct_type,
      parent_element: 'MVHR',
      length: 4,
      coordinates: [{ x: 0, y: 0, z: 2 }, { x: 4, y: 3, z: 2 }],
    });
    const [mainId] = store.getState().addElements([duct('Main', 'supply'), duct('Other role', 'extract')]);
    const isNetwork = serviceNetworkSegmentFilter({
      type: 'MechanicalVentilationDuctwork',
      parent_element: 'MVHR',
      duct_type: 'supply',
    })!;
    const before = store.getState();
    expect(planServiceLineTeeSplits(before.elementsById, isNetwork, [{ x: 3.997, y: 2.998, z: 2 }])).toEqual([]);
    // A drawn end on the 0.01 m grid, a few mm off the diagonal main.
    const splits = planServiceLineTeeSplits(before.elementsById, isNetwork, [{ x: 0, y: 3, z: 2 }, { x: 1.6, y: 1.21, z: 2 }]);
    expect(splits.map((split) => [split.endIndex, split.elementId])).toEqual([[1, mainId]]);
    const [split] = splits;
    const { point, head, tail: tailCoords } = split!;
    if (!head || !tailCoords) throw new Error('the end lands inside the main, so the main splits');
    // Exact projection: both pieces stay colinear with the main and meet the branch end.
    expect(head[1]).toEqual(point);
    expect(tailCoords[0]).toEqual(point);
    expect(point.x * 3 - point.y * 4).toBeCloseTo(0, 12);

    // As the duct draw click applies it: the head in place, then the branch and the tail together.
    before.updateElement(split!.elementId, { coordinates: head, length: lengthOf(head) }, true);
    const [branchId, tailId] = before.addElements([
      { ...duct('', 'supply'), length: 1, coordinates: [{ ...point }, { x: point.x, y: point.y + 1, z: 2 }] },
      { ...before.elementsById[mainId!]!, name: '', coordinates: tailCoords, length: lengthOf(tailCoords) } as never,
    ]);

    const after = store.getState();
    expect(after.history).toHaveLength(before.history.length + 1);
    const main = after.elementsById[mainId!]! as Element & { length: number };
    const tail = after.elementsById[tailId!]! as Element & { length: number; duct_type: string };
    expect([main.name, main.length, main.coordinates[1]]).toEqual(['Main', 2.01, point]);
    expect(after.elementsById[branchId!]!.coordinates[0]).toEqual(point);
    expect(tail.name).not.toBe('Main');
    expect([tail.length, tail.duct_type, tail.coordinates]).toEqual([2.99, 'supply', tailCoords]);
  });
});

describe('applyAngleSnapIfClose', () => {
  it('snaps a near-orthogonal segment to a cardinal direction', () => {
    const result = applyAngleSnapIfClose({ x: 4, y: 1.05 }, { x: 1, y: 1 }, 2);
    expect(result.snapped).toBe(true);
    expect(result.cardinal).toBe(0);
    expect(result.point.x).toBeCloseTo(4.0004166377355);
    expect(result.point.y).toBe(1);
  });
});

describe('snapCornerToOtherCornersFromCache', () => {
  it('returns the winning source element and source vertex order', () => {
    const elementsById = {
      first: {
        id: 'first',
        type: 'BuildingElementOpaque',
        name: 'First',
        coordinates: [
          { x: -10, y: -10, z: 0 },
          { x: -9, y: -10, z: 0 },
        ],
      },
      target: {
        id: 'target',
        type: 'BuildingElementOpaque',
        name: 'Target',
        coordinates: [
          { x: 5, y: 5, z: 0 },
          { x: 6, y: 5, z: 0 },
          { x: 6, y: 6, z: 0 },
        ],
      },
    } as unknown as Parameters<typeof buildGeometrySnapCache>[0];

    const result = snapCornerToOtherCornersFromCache(
      { x: 6.01, y: 6 },
      '__draw__',
      buildGeometrySnapCache(elementsById),
      0.05,
    );

    expect(result).toMatchObject({
      x: 6,
      y: 6,
      elementId: 'target',
      order: 4,
      sourceVertexOrder: 2,
    });
  });
});

describe('resolveDrawSnapPoint', () => {
  const tol = 0.05;
  const angleTol = 5;

  it('snaps first point to nearest wall edge', () => {
    const elementsById = elementsFixture({
      w1: {
        id: 'w1',
        type: 'BuildingElementPartyWall',
        name: 'p',
        coordinates: [
          { x: 0, y: 0, z: 0 },
          { x: 10, y: 0, z: 0 },
        ],
      },
    });
    const r = resolveDrawSnapPoint({
      mouseWorld: { x: 5, y: 0.02 },
      lastPoint: null,
      elementsById,
      excludeElementId: '__draw__',
      snapTol: tol,
      orthogonalModifierHeld: false,
      angleTolDeg: angleTol,
    });
    expect(r.geometrySnap).toBe(true);
    expect(r.point.x).toBeCloseTo(5);
    expect(r.point.y).toBeCloseTo(0);
    expect(r.snap).toEqual({ kind: 'parent-edge', sourceElementId: 'w1' });
  });

  it('prefers a corner over an edge when both are within tolerance', () => {
    const elementsById = elementsFixture({
      w1: {
        id: 'w1',
        type: 'BuildingElementOpaque',
        name: 'w',
        coordinates: [
          { x: 0, y: 0, z: 0 },
          { x: 10, y: 0, z: 0 },
        ],
      },
      w2: {
        id: 'w2',
        type: 'BuildingElementOpaque',
        name: 'w2',
        coordinates: [
          { x: 10, y: 0, z: 0 },
          { x: 10, y: 10, z: 0 },
        ],
      },
    });
    const r = resolveDrawSnapPoint({
      mouseWorld: { x: 10, y: 0.02 },
      lastPoint: { x: 2, y: 5 },
      elementsById,
      excludeElementId: '__draw__',
      snapTol: tol,
      orthogonalModifierHeld: false,
      angleTolDeg: angleTol,
    });
    expect(r.geometrySnap).toBe(true);
    expect(r.point.x).toBe(10);
    expect(r.point.y).toBe(0);
    expect(r.snap).toEqual({
      kind: 'corner',
      sourceElementId: 'w1',
      sourceVertexOrder: 1,
    });
  });

  it('with Shift orthogonal, snaps to edge on the axis-aligned ray', () => {
    const elementsById = elementsFixture({
      w1: {
        id: 'w1',
        type: 'BuildingElementAdjacentConditionedSpace',
        name: 'a',
        coordinates: [
          { x: 5, y: -5, z: 0 },
          { x: 5, y: 5, z: 0 },
        ],
      },
    });
    const last = { x: 0, y: 0 };
    const r = resolveDrawSnapPoint({
      mouseWorld: { x: 5, y: 0.02 },
      lastPoint: last,
      elementsById,
      excludeElementId: '__draw__',
      snapTol: tol,
      orthogonalModifierHeld: true,
      angleTolDeg: angleTol,
    });
    expect(r.geometrySnap).toBe(true);
    expect(r.point.x).toBeCloseTo(5);
    expect(r.point.y).toBeCloseTo(0);
    expect(r.snap).toEqual({ kind: 'ortho-lock', sourceElementId: 'w1' });
  });

  it('returns the same result with a precomputed snap cache', () => {
    const elementsById = elementsFixture({
      w1: {
        id: 'w1',
        type: 'BuildingElementOpaque',
        name: 'w',
        coordinates: [
          { x: 0, y: 0, z: 0 },
          { x: 10, y: 0, z: 0 },
        ],
      },
      w2: {
        id: 'w2',
        type: 'BuildingElementPartyWall',
        name: 'p',
        coordinates: [
          { x: 10, y: 0, z: 0 },
          { x: 10, y: 8, z: 0 },
        ],
      },
    });
    const params = {
      mouseWorld: { x: 10, y: 0.03 },
      lastPoint: { x: 2, y: 5 },
      elementsById,
      excludeElementId: '__draw__',
      snapTol: tol,
      orthogonalModifierHeld: false,
      angleTolDeg: angleTol,
    };

    const uncached = resolveDrawSnapPoint(params);
    const cached = resolveDrawSnapPoint({
      ...params,
      snapCache: buildGeometrySnapCache(elementsById),
    });

    expect(cached).toEqual(uncached);
  });

  it('keeps indexed corner snapping across spatial cell boundaries', () => {
    const elementsById = elementsFixture({
      wall: {
        id: 'wall',
        type: 'BuildingElementOpaque',
        name: 'Wall',
        coordinates: [
          { x: 0.49, y: 0, z: 0 },
          { x: 1, y: 0, z: 0 },
        ],
      },
    });

    const result = resolveDrawSnapPoint({
      mouseWorld: { x: 0.51, y: 0 },
      lastPoint: null,
      elementsById,
      snapCache: buildGeometrySnapCache(elementsById),
      excludeElementId: '__draw__',
      snapTol: 0.05,
      orthogonalModifierHeld: false,
      angleTolDeg: 5,
    });

    expect(result.geometrySnap).toBe(true);
    expect(result.point).toEqual({ x: 0.49, y: 0 });
    expect(result.snap).toEqual({
      kind: 'corner',
      sourceElementId: 'wall',
      sourceVertexOrder: 0,
    });
  });

  it('identifies perpendicular-foot and cardinal tiers', () => {
    const elementsById = {
      wall: {
        id: 'wall',
        type: 'BuildingElementOpaque',
        name: 'Wall',
        coordinates: [
          { x: 0, y: 0, z: 0 },
          { x: 10, y: 0, z: 0 },
        ],
      },
    } as unknown as Parameters<typeof buildGeometrySnapCache>[0];
    const snapCache = buildGeometrySnapCache(elementsById);

    const perpendicular = resolveDrawSnapPoint({
      mouseWorld: { x: 5, y: 0.02 },
      lastPoint: { x: 5, y: 4 },
      elementsById,
      snapCache,
      excludeElementId: '__draw__',
      snapTol: tol,
      orthogonalModifierHeld: false,
      angleTolDeg: angleTol,
    });
    expect(perpendicular.snap).toEqual({ kind: 'perp-foot', sourceElementId: 'wall' });

    const cardinal = resolveDrawSnapPoint({
      mouseWorld: { x: 4, y: 0.1 },
      lastPoint: { x: 0, y: 0 },
      elementsById: {},
      excludeElementId: '__draw__',
      snapTol: tol,
      orthogonalModifierHeld: false,
      angleTolDeg: angleTol,
    });
    expect(cardinal.snap).toEqual({ kind: 'cardinal', value: 0 });
  });

  it('identifies a plain orthogonal axis lock when no geometry tier wins', () => {
    const result = resolveDrawSnapPoint({
      mouseWorld: { x: 4, y: 1 },
      lastPoint: { x: 0, y: 0 },
      elementsById: {},
      excludeElementId: '__draw__',
      snapTol: tol,
      orthogonalModifierHeld: true,
      angleTolDeg: angleTol,
    });

    expect(result.snap).toEqual({ kind: 'ortho-lock' });
  });
});

describe('resolveOpeningSegmentParentFromCache', () => {
  it('passes over a wall the caller does not accept (a part wall that refuses the opening)', () => {
    const line = (id: string, y: number) => ({ id, type: 'BuildingElementOpaque', name: id, coordinates: [{ x: 0, y, z: 0 }, { x: 10, y, z: 0 }] });
    const elementsById = { near: line('near', 0), far: line('far', 0.04) } as unknown as Record<string, Element>;
    const opening = [{ x: 2, y: 0.01, z: 0 }, { x: 4, y: 0.01, z: 0 }];
    const resolve = (accepts?: (parent: Element) => boolean) => resolveOpeningSegmentParentFromCache(
      opening, buildGeometrySnapCache(elementsById), elementsById, '__draw__', 0.05, undefined, accepts);
    expect(resolve()?.parentName).toBe('near');
    expect(resolve((parent) => parent.id !== 'near')?.parentName).toBe('far');
    expect(resolve(() => false)).toBeNull();
  });

  it('projects a drawn opening onto an opaque wall and returns its parent name', () => {
    const elementsById = elementsFixture({
      wall: {
        id: 'wall',
        type: 'BuildingElementOpaque',
        name: 'Rear Wall',
        coordinates: [
          { x: 0, y: 0, z: 0 },
          { x: 10, y: 0, z: 0 },
        ],
      },
    });

    const result = resolveOpeningSegmentParentFromCache(
      [
        { x: 2, y: 0.03, z: 0 },
        { x: 4, y: 0.03, z: 0 },
      ],
      buildGeometrySnapCache(elementsById),
      elementsById,
      '__draw__',
      0.05,
    );

    expect(result?.parentName).toBe('Rear Wall');
    expect(result?.coordinates).toEqual([
      { x: 2, y: 0, z: 0 },
      { x: 4, y: 0, z: 0 },
    ]);
  });

  it('does not auto-parent openings to adjacent or party elements', () => {
    const elementsById = elementsFixture({
      adjacent: {
        id: 'adjacent',
        type: 'BuildingElementAdjacentConditionedSpace',
        name: 'Party Floor',
        coordinates: [
          { x: 0, y: 0, z: 0 },
          { x: 10, y: 0, z: 0 },
        ],
      },
    });

    const result = resolveOpeningSegmentParentFromCache(
      [
        { x: 2, y: 0.03, z: 0 },
        { x: 4, y: 0.03, z: 0 },
      ],
      buildGeometrySnapCache(elementsById),
      elementsById,
      '__draw__',
      0.05,
    );

    expect(result).toBeNull();
  });

  it('hosts a flat\'s front door on its corridor wall and a door on a party wall on every target, never on an internal wall', () => {
    const wall = (id: string, type: Element['type'], y: number) => ({
      id, type, name: id, coordinates: [{ x: 0, y, z: 0 }, { x: 10, y, z: 0 }],
    });
    const elementsById = elementsFixture({
      corridor: { ...wall('Corridor Wall', 'BuildingElementAdjacentUnconditionedSpace_Simple', 0), id: 'corridor' },
      party: { ...wall('Party Wall', 'BuildingElementPartyWall', 5), id: 'party' },
      internal: { ...wall('Hall Partition', 'BuildingElementAdjacentConditionedSpace', 10), id: 'internal' },
    });
    const cache = buildGeometrySnapCache(elementsById);
    const door = (y: number, hostTypes?: ReadonlySet<string>) => resolveOpeningSegmentParentFromCache(
      [{ x: 2, y: y + 0.03, z: 0 }, { x: 3, y: y + 0.03, z: 0 }], cache, elementsById, '__draw__', 0.05, hostTypes);

    expect(door(0, DOOR_HOST_TYPES)?.parentName).toBe('Corridor Wall');
    expect(door(5, DOOR_HOST_TYPES)?.parentName).toBe('Party Wall');
    expect(door(10, DOOR_HOST_TYPES)).toBeNull();
    // A window still takes only an external wall: HEM has no window to an unheated or heated space.
    expect(door(0)).toBeNull();
    expect(door(5)).toBeNull();
    // On an existing building on HEM:EPC a window also goes in a party wall or a wall to an unheated space.
    expect(door(0, openingHostTypes('window', true))?.parentName).toBe('Corridor Wall');
    expect(door(5, openingHostTypes('window', true))?.parentName).toBe('Party Wall');
    expect(door(10, openingHostTypes('window', true))).toBeNull();
  });

  // A new assessor drew a window over a party wall on HEM:FHS: no window was placed, and nothing said why.
  it('says why the Window tool places no window on a party wall or a wall to an unheated space, with the fix', () => {
    const elementsById = elementsFixture({
      party: { id: 'party', type: 'BuildingElementPartyWall', name: 'Party Wall', coordinates: [{ x: 0, y: 5, z: 0 }, { x: 10, y: 5, z: 0 }] },
      internal: { id: 'internal', type: 'BuildingElementAdjacentConditionedSpace', name: 'Hall Partition', coordinates: [{ x: 0, y: 10, z: 0 }, { x: 10, y: 10, z: 0 }] },
    });
    const cache = buildGeometrySnapCache(elementsById);
    const fhs = { targetLabel: 'HEM:FHS', constructionBands: false, modelProfile: 'fhs', pathwayUnstated: false } as const;
    const refusal = (y: number, rules: typeof fhs | { targetLabel: string; constructionBands: boolean; modelProfile: 'epc'; pathwayUnstated: boolean }) =>
      windowWallRefusalAt([{ x: 2, y: y + 0.03, z: 0 }, { x: 3, y: y + 0.03, z: 0 }], cache, elementsById, 0.05, rules);
    // A party wall stays one: the fix moves the window.
    expect(refusal(5, fhs)).toBe("'Party Wall' is a party wall. HEM:FHS takes no window in it. Put the window in an outside wall.");
    expect(refusal(5, { targetLabel: 'HEM:EPC', constructionBands: false, modelProfile: 'epc', pathwayUnstated: false }))
      .toBe("'Party Wall' is a party wall. HEM:EPC (new build) takes no window in it. Put the window in an outside wall.");
    // HEM:EPC with the dwelling not yet a new build or existing: an existing building takes the window.
    expect(refusal(5, { targetLabel: 'HEM:EPC', constructionBands: false, modelProfile: 'epc', pathwayUnstated: true }))
      .toBe("'Party Wall' is a party wall. HEM:EPC takes a window in it only on an existing building. Put the window in an outside wall, or make the dwelling an existing building in Global Settings.");
    expect(windowWallRefusal({ type: 'BuildingElementAdjacentUnconditionedSpace_Simple', name: 'Garage Wall', coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }] } as never,
      { targetLabel: 'HEM:EPC', constructionBands: false, modelProfile: 'epc', pathwayUnstated: true }))
      .toBe("'Garage Wall' is an unheated boundary wall. HEM:EPC takes a window in it only on an existing building. Put the window in an outside wall, make 'Garage Wall' an outside wall, or make the dwelling an existing building in Global Settings.");
    expect(refusal(5, { targetLabel: 'HEM:EPC', constructionBands: true, modelProfile: 'epc', pathwayUnstated: false })).toBeNull();
    // An internal wall takes no window on any target, and is no party or unheated wall: nothing to name.
    expect(refusal(10, fhs)).toBeNull();
  });

  // A new user drew a door over a wall while F3 showed: the message said to draw along a wall, which they had done.
  it('says which floor a wall under a refused door is on, by its plan position, with the floor switcher\'s label', () => {
    const elementsById = elementsFixture({
      ground: { id: 'ground', type: 'BuildingElementOpaque', name: 'Wall (N)', coordinates: [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }] },
      first: { id: 'first', type: 'BuildingElementPartyWall', name: 'Party Wall (E)', coordinates: [{ x: 10, y: 0, z: 1 }, { x: 10, y: 8, z: 1 }] },
      internal: { id: 'internal', type: 'BuildingElementAdjacentConditionedSpace', name: 'Hall Partition', coordinates: [{ x: 0, y: 5, z: 0 }, { x: 10, y: 5, z: 0 }] },
    });
    const cache = buildGeometrySnapCache(elementsById);
    const message = (a: [number, number], b: [number, number], z: number) =>
      doorOffWallMessage([{ x: a[0], y: a[1], z }, { x: b[0], y: b[1], z }], cache, elementsById, 0.1);

    expect(message([2, 0.03], [3, 0.03], 2)).toBe('Show F1, then draw the door on Wall (N).');
    expect(message([10.02, 2], [10.02, 3], 0)).toBe('Show F2, then draw the door on Party Wall (E).');
    // An internal wall takes no door on any floor, and empty plan is off every wall.
    expect(message([2, 5], [3, 5], 1)).toBe(DOOR_OFF_WALL_MESSAGE);
    expect(message([2, 3], [3, 3], 0)).toBe(DOOR_OFF_WALL_MESSAGE);
  });

  // The click is on a wall of its own floor that takes no door: that wall is the reason, not one on another floor.
  it('says only to draw along a door wall when the click is on a wall of its own floor, whatever is above it', () => {
    const elementsById = elementsFixture({
      partition: { id: 'partition', type: 'BuildingElementAdjacentConditionedSpace', name: 'Hall Partition', coordinates: [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }] },
      upper: { id: 'upper', type: 'BuildingElementOpaque', name: 'Wall (S)', coordinates: [{ x: 0, y: 0, z: 1 }, { x: 10, y: 0, z: 1 }] },
    });
    const cache = buildGeometrySnapCache(elementsById);
    const line = (z: number) => [{ x: 2, y: 0.03, z }, { x: 3, y: 0.03, z }];
    // F1: the partition under F2's Wall (S).
    expect(doorOffWallMessage(line(0), cache, elementsById, 0.1)).toBe(DOOR_OFF_WALL_MESSAGE);
    // F3: nothing there on its own floor, so F2's wall is named.
    expect(doorOffWallMessage(line(2), cache, elementsById, 0.1)).toBe('Show F2, then draw the door on Wall (S).');
  });

  it('prefers an eligible opaque wall on the opening storey when walls overlap in plan', () => {
    const elementsById = elementsFixture({
      firstFloorWall: {
        id: 'firstFloorWall',
        type: 'BuildingElementOpaque',
        name: 'First Floor Wall',
        coordinates: [
          { x: 0, y: 0, z: 1 },
          { x: 10, y: 0, z: 1 },
        ],
      },
      groundWall: {
        id: 'groundWall',
        type: 'BuildingElementOpaque',
        name: 'Ground Wall',
        coordinates: [
          { x: 0, y: 0, z: 0 },
          { x: 10, y: 0, z: 0 },
        ],
      },
    });

    const result = resolveOpeningSegmentParentFromCache(
      [
        { x: 2, y: 0.03, z: 0 },
        { x: 4, y: 0.03, z: 0 },
      ],
      buildGeometrySnapCache(elementsById),
      elementsById,
      '__draw__',
      0.05,
    );

    expect(result?.parentName).toBe('Ground Wall');
    expect(result?.coordinates).toEqual([
      { x: 2, y: 0, z: 0 },
      { x: 4, y: 0, z: 0 },
    ]);
  });

  it('does not auto-parent an opening to a wall on another storey', () => {
    const elementsById = elementsFixture({
      firstFloorWall: {
        id: 'firstFloorWall',
        type: 'BuildingElementOpaque',
        name: 'First Floor Wall',
        coordinates: [
          { x: 0, y: 0, z: 1 },
          { x: 10, y: 0, z: 1 },
        ],
      },
    });

    const result = resolveOpeningSegmentParentFromCache(
      [
        { x: 2, y: 0.03, z: 0 },
        { x: 4, y: 0.03, z: 0 },
      ],
      buildGeometrySnapCache(elementsById),
      elementsById,
      '__draw__',
      0.05,
    );

    expect(result).toBeNull();
  });
});

describe('getExactSnappedVertices', () => {
  it('treats building-element vertices as snapped when x/y match on the same storey', () => {
    const wall = elementFixture({
      id: 'wall',
      type: 'BuildingElementPartyWall',
      coordinates: [
        { x: 1, y: 2, z: 0.1 },
        { x: 5, y: 2, z: 0.1 },
      ],
    });
    const polygon = elementFixture({
      id: 'polygon',
      type: 'BuildingElementAdjacentConditionedSpace',
      coordinates: [
        { x: 1, y: 2, z: 0.9 },
        { x: 2, y: 2, z: 0.9 },
        { x: 2, y: 3, z: 0.9 },
      ],
    });

    expect(getExactSnappedVertices(wall, { wall, polygon })).toEqual(new Set([0]));
  });

  it('does not treat building-element vertices on different storeys as snapped', () => {
    const wall = elementFixture({
      id: 'wall',
      type: 'BuildingElementPartyWall',
      coordinates: [
        { x: 1, y: 2, z: 0 },
        { x: 5, y: 2, z: 0 },
      ],
    });
    const polygon = elementFixture({
      id: 'polygon',
      type: 'BuildingElementAdjacentConditionedSpace',
      coordinates: [
        { x: 1, y: 2, z: 1 },
        { x: 2, y: 2, z: 1 },
        { x: 2, y: 3, z: 1 },
      ],
    });

    expect(getExactSnappedVertices(wall, { wall, polygon })).toEqual(new Set());
  });

  it('keeps exact z matching for non-building elements', () => {
    const point = elementFixture({
      id: 'point',
      type: 'Appliance',
      coordinates: [{ x: 1, y: 2, z: 0.1 }],
    });
    const other = elementFixture({
      id: 'other',
      type: 'Appliance',
      coordinates: [{ x: 1, y: 2, z: 0.9 }],
    });

    expect(getExactSnappedVertices(point, { point, other })).toEqual(new Set());
  });

  it('only counts a duct end as snapped within its own network, not on a wall corner', () => {
    const el = (id: string, type: string, coordinates: Element['coordinates'], extra: object = {}) =>
      ({ id, type, name: id, coordinates, ...extra }) as unknown as Element;
    const wall = el('wall', 'BuildingElementOpaque', [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }]);
    const duct = el('duct', 'MechanicalVentilationDuctwork', [{ x: 0, y: 0, z: 0 }, { x: 2, y: 2, z: 0 }], {
      parent_element: 'MV',
    });
    const sibling = el('sibling', 'MechanicalVentilationDuctwork', [{ x: 2, y: 2, z: 0 }, { x: 3, y: 3, z: 0 }], {
      parent_element: 'MV',
    });

    expect(getExactSnappedVertices(duct, { wall, duct, sibling })).toEqual(new Set([1]));
    expect(getExactSnappedVertices(wall, { wall, duct, sibling })).toEqual(new Set());
  });

  it('meets an upper-storey unit at its storey base height, not its storey index', () => {
    const effectiveFloors = [
      { id: 'f0', name: '0', zIndex: 0, height: 2.5, isRoofSpace: false },
      { id: 'f1', name: '1', zIndex: 1, height: 2.5, isRoofSpace: false },
    ] as StackFloor[];
    const unit = { id: 'unit', name: 'MV', type: 'MechanicalVentilation', floorId: 'f1', coordinates: [{ x: 0, y: 0, z: 1 }] } as unknown as Element;
    const duct = (id: string, z: number) => ({ id, name: id, type: 'MechanicalVentilationDuctwork', parent_element: 'MV',
      coordinates: [{ x: 0, y: 0, z }, { x: 2, y: 0, z }] }) as unknown as Element;
    const byId = { unit, metres: duct('metres', 2.5), index: duct('index', 1) };
    expect(getExactSnappedVertices(byId.metres, byId, { effectiveFloors })).toEqual(new Set([0]));
    expect(getExactSnappedVertices(byId.index, { unit, index: byId.index }, { effectiveFloors })).toEqual(new Set());
    expect(getExactSnappedVertices(unit, { unit, metres: byId.metres }, { effectiveFloors })).toEqual(new Set([0]));
    // Connected drag of the unit carries the metre-z duct end; Snap welds a near end onto it in metres.
    expect(findConnectedDragNeighbours(unit, byId, 2, effectiveFloors)).toEqual([{ elementId: 'metres', vertexIndex: 0 }]);
    const near = duct('near', 2.52);
    expect(planServiceLineEndpointWelds({ unit, near }, ['near'], 0.05, effectiveFloors))
      .toEqual([{ elementId: 'near', vertexIndex: 0, newPosition: { x: 0, y: 0, z: 2.5 } }]);
  });

  it('welds, snap-dots and Alt-carries a primary pipe end on paired upper-storey plant in metres, never a combi', () => {
    const effectiveFloors = [0, 1].map((zIndex) => ({ id: `f${zIndex}`, name: String(zIndex), zIndex, height: 2.5, isRoofSpace: false })) as StackFloor[];
    const tank = (id: string, type: string, x: number) => ({ id, name: id, type: 'System', subcategory: 'HotWaterSource', floorId: 'f1',
      coordinates: [{ x, y: 0, z: 1 }], extra_json: { HotWaterSource: { hw: { type, HeatSource: { hp: { type: 'HeatSourceWet', name: 'hp' } } } } } }) as unknown as Element;
    const heatPump = { id: 'hp', name: 'hp', type: 'System', subcategory: 'HeatSourceWet', floorId: 'f0', coordinates: [{ x: 9, y: 9, z: 0 }],
      extra_json: { HeatSourceWet: { hp: { type: 'HeatPump' } } } } as unknown as Element;
    const [cylinder, combi] = [tank('cylinder', 'StorageTank', 0), tank('combi', 'CombiBoiler', 5)];
    const pipe = (id: string, x: number, z: number, pipework_type = 'primary') => ({ id, name: id, type: 'WaterPipework', pipework_type,
      coordinates: [{ x, y: 0, z }, { x: x + 2, y: 0, z }] }) as unknown as Element;
    const plant = { heatPump, cylinder, combi };
    const near = pipe('near', 0, 2.52);
    expect(planServiceLineEndpointWelds({ ...plant, near }, ['near'], 0.05, effectiveFloors))
      .toEqual([{ elementId: 'near', vertexIndex: 0, newPosition: { x: 0, y: 0, z: 2.5 } }]);
    const distribution = pipe('distribution', 0, 2.52, 'distribution');
    expect(planServiceLineEndpointWelds({ ...plant, distribution }, ['distribution'], 0.05, effectiveFloors)).toEqual([]);
    const [welded, onCombi] = [pipe('welded', 0, 2.5), pipe('onCombi', 5, 2.5)];
    const byId = { ...plant, welded, onCombi };
    expect(getExactSnappedVertices(welded, byId, { effectiveFloors })).toEqual(new Set([0]));
    expect(getExactSnappedVertices(onCombi, byId, { effectiveFloors })).toEqual(new Set());
    expect(planServiceLineEndpointWelds({ ...plant, onCombi: pipe('onCombi', 5, 2.52) }, ['onCombi'], 0.05, effectiveFloors)).toEqual([]);
    expect(findConnectedDragNeighbours(cylinder, byId, 2, effectiveFloors)).toEqual([{ elementId: 'welded', vertexIndex: 0 }]);
    expect(findConnectedDragNeighbours(combi, byId, 2, effectiveFloors)).toEqual([]);
  });
});

describe('getWallSupportedSnappedVertices', () => {
  it('treats same-storey polygon vertices on wall line segments as supported', () => {
    const ground = elementFixture({
      id: 'ground',
      type: 'BuildingElementGround',
      coordinates: [
        { x: 2, y: 0, z: 0.8 },
        { x: 8, y: 0, z: 0.8 },
        { x: 8, y: 5, z: 0.8 },
        { x: 2, y: 5, z: 0.8 },
      ],
    });
    const wallSouth = elementFixture({
      id: 'wall-south',
      type: 'BuildingElementOpaque',
      coordinates: [
        { x: 0, y: 0, z: 0.1 },
        { x: 10, y: 0, z: 0.1 },
      ],
    });
    const wallEast = elementFixture({
      id: 'wall-east',
      type: 'BuildingElementOpaque',
      coordinates: [
        { x: 8, y: -1, z: 0.1 },
        { x: 8, y: 6, z: 0.1 },
      ],
    });
    const wallNorth = elementFixture({
      id: 'wall-north',
      type: 'BuildingElementPartyWall',
      coordinates: [
        { x: 10, y: 5, z: 0.1 },
        { x: 0, y: 5, z: 0.1 },
      ],
    });
    const wallWest = elementFixture({
      id: 'wall-west',
      type: 'BuildingElementAdjacentConditionedSpace',
      coordinates: [
        { x: 2, y: 6, z: 0.1 },
        { x: 2, y: -1, z: 0.1 },
      ],
    });
    const elementsById = { ground, wallSouth, wallEast, wallNorth, wallWest };

    expect(getExactSnappedVertices(ground, elementsById)).toEqual(new Set());
    expect(getWallSupportedSnappedVertices(ground, elementsById)).toEqual(new Set([0, 1, 2, 3]));
  });

  it('does not treat a different-storey wall segment as supporting a polygon vertex', () => {
    const ground = elementFixture({
      id: 'ground',
      type: 'BuildingElementGround',
      coordinates: [{ x: 5, y: 0, z: 0 }],
    });
    const upperWall = elementFixture({
      id: 'upper-wall',
      type: 'BuildingElementOpaque',
      coordinates: [
        { x: 0, y: 0, z: 1 },
        { x: 10, y: 0, z: 1 },
      ],
    });

    expect(getWallSupportedSnappedVertices(ground, { ground, upperWall })).toEqual(new Set());
  });

  // A T-junction: internal and party walls meet an external wall part-way along its span.
  const lineWall = (id: string, type: string, a: [number, number], b: [number, number], z = 0) =>
    ({ id, name: id, type, coordinates: [{ x: a[0], y: a[1], z }, { x: b[0], y: b[1], z }] }) as unknown as Element;

  it('counts a line wall end on a same-storey wall span (a T-end), not one just past its end', () => {
    const host = lineWall('host', 'BuildingElementOpaque', [0, 0], [10, 0]);
    // Edge-glided onto a diagonal host: off the 0.01 m grid, floating-point close to the line.
    const diagonal = lineWall('diag', 'BuildingElementPartyWall', [0, 5], [3, 9]);
    const t = 0.37;
    const byId: Record<string, Element> = {
      host,
      diagonal,
      stem: lineWall('stem', 'BuildingElementAdjacentConditionedSpace', [4, 0.004], [4, 3]),
      past: lineWall('past', 'BuildingElementAdjacentConditionedSpace', [10.005, 0], [10.005, 3]),
      upper: lineWall('upper', 'BuildingElementAdjacentConditionedSpace', [6, 0], [6, 3], 2.5),
      glided: lineWall('glided', 'BuildingElementAdjacentUnconditionedSpace_Simple', [0 + 3 * t, 5 + 4 * t], [-2, 9]),
      onWindow: lineWall('onWindow', 'BuildingElementAdjacentConditionedSpace', [20.5, 0], [20.5, 3]),
      window: { id: 'window', type: 'BuildingElementTransparent', coordinates: [{ x: 20, y: 0, z: 0 }, { x: 21, y: 0, z: 0 }] } as unknown as Element,
      door: { ...lineWall('door', 'BuildingElementOpaque', [30, 0], [31, 0]), is_external_door: true } as unknown as Element,
      onDoor: lineWall('onDoor', 'BuildingElementAdjacentConditionedSpace', [30.5, 0], [30.5, 3]),
      noise: lineWall('noise', 'BuildingElementAdjacentConditionedSpace', [3 + 0.6e-9, 9 + 0.8e-9], [5, 12]),
    };
    const supported = (id: string) => [...getWallSupportedSnappedVertices(byId[id]!, byId)];
    expect(getExactSnappedVertices(byId.stem!, byId)).toEqual(new Set());
    expect(supported('stem')).toEqual([0]);
    expect(supported('past')).toEqual([]); // 5 mm beyond the host's end is a gap
    expect(supported('upper')).toEqual([]); // the host is on another storey
    expect(supported('glided')).toEqual([0]);
    expect(supported('onWindow')).toEqual([]); // a window is never a wall host
    expect(supported('onDoor')).toEqual([]); // nor is an external door
    expect(supported('noise')).toEqual([0]); // 1e-9 m past a diagonal's end: float noise, still on it
  });
});

describe('findClosestSnapCorner', () => {
  // Shared by ElementRenderer's 2D vertex-drag snap and GeometryCanvas3D's 3D vertex-drag snap
  // (both previously carried their own copy of this loop). findClosestSnapCorner only consumes
  // SnapCornerTarget[], so the cache is built directly from targets rather than Element fixtures.
  const cache = buildGeometrySnapCacheFromTargets(
    [
      { elementId: 'near', order: 0, sourceVertexOrder: 3, x: 1, y: 0, z: 0 },
      { elementId: 'far', order: 1, sourceVertexOrder: 4, x: 5, y: 0, z: 0 },
    ],
    [],
  );

  it('returns the closest corner within tolerance', () => {
    const result = findClosestSnapCorner({ x: 0.95, y: 0 }, cache, 0.5);
    expect(result).toMatchObject({
      x: 1,
      y: 0,
      elementId: 'near',
      sourceVertexOrder: 3,
    });
  });

  it('returns null when nothing is within tolerance', () => {
    expect(findClosestSnapCorner({ x: 3, y: 0 }, cache, 0.5)).toBeNull();
  });

  it('breaks distance ties by insertion order', () => {
    const tiedCache = buildGeometrySnapCacheFromTargets(
      [
        { elementId: 'first', order: 0, sourceVertexOrder: 0, x: 0, y: 1, z: 0 },
        { elementId: 'second', order: 1, sourceVertexOrder: 0, x: 0, y: -1, z: 0 },
      ],
      [],
    );
    const result = findClosestSnapCorner({ x: 0, y: 0 }, tiedCache, 5);
    expect(result?.elementId).toBe('first');
  });

  it('applies isExcluded and isEligible filters (the 2D/3D call-site divergence)', () => {
    // isExcluded alone (matches GeometryCanvas3D.snap3DPlanPoint's excludedElementIds set)
    expect(
      findClosestSnapCorner({ x: 1, y: 0 }, cache, 0.5, {
        isExcluded: (target) => target.elementId === 'near',
      }),
    ).toBeNull();
    // isEligible alone (matches ElementRenderer.findCornerVertexSnapTarget's same-storey gate)
    expect(
      findClosestSnapCorner({ x: 1, y: 0 }, cache, 0.5, {
        isEligible: () => false,
      }),
    ).toBeNull();
  });

  it('includes a target exactly at the tolerance boundary', () => {
    const boundaryCache = buildGeometrySnapCacheFromTargets(
      [{ elementId: 'target', order: 0, sourceVertexOrder: 0, x: 1, y: 0, z: 0 }],
      [],
    );
    expect(findClosestSnapCorner({ x: 0, y: 0 }, boundaryCache, 1)?.elementId).toBe('target');
  });
});

const wall = { type: 'BuildingElementOpaque' };
const duct = { type: 'MechanicalVentilationDuctwork' };
const unit = { type: 'MechanicalVentilation' };

describe('pointsConnected', () => {
  it('uses the storey for building pairs, exact xyz for mixed pairs and 5 mm for service pairs', () => {
    expect(pointsConnected(wall, { x: 1, y: 2, z: 0 }, wall, { x: 1, y: 2, z: 0.4 })).toBe(true);
    expect(pointsConnected(wall, { x: 1, y: 2, z: 0 }, wall, { x: 1, y: 2, z: 1 })).toBe(false);
    expect(pointsConnected(duct, { x: 1, y: 2, z: 0 }, duct, { x: 1, y: 2, z: 0.4 })).toBe(false);
    expect(pointsConnected(duct, { x: 1, y: 2, z: 0 }, wall, { x: 1, y: 2, z: 0.4 })).toBe(false);
    // A 2 dp duct end next to an unrounded unit point connects; a 1 cm miss doesn't.
    expect(pointsConnected(duct, { x: 3.14, y: 2, z: 0 }, unit, { x: 3.14159, y: 2.0031, z: 0 })).toBe(true);
    expect(pointsConnected(duct, { x: 3.13, y: 2, z: 0 }, unit, { x: 3.14159, y: 2, z: 0 })).toBe(false);
    expect(pointsConnected(wall, { x: 1, y: 2, z: 0 }, wall, { x: 1, y: 2.001, z: 0 })).toBe(false);
    expect(pointsConnected(wall, { x: 1, y: 2, z: 0 }, duct, { x: 1, y: 2.003, z: 0 })).toBe(false);
  });
});

describe('planServiceLineEndpointWelds', () => {
  it('welds duct ends onto the unit and each other, never across roles, and pipes within one type', () => {
    const ductLine = (id: string, role: string, start: { x: number; y: number }, end: { x: number; y: number }) => ({
      id, name: id, type: 'MechanicalVentilationDuctwork', duct_type: role, parent_element: 'MVHR',
      coordinates: [{ ...start, z: 0 }, { ...end, z: 0 }],
    });
    const pipeLine = (id: string, pipework_type: string, start: { x: number; y: number }, end: { x: number; y: number }) => ({
      id, name: id, type: 'WaterPipework', pipework_type, coordinates: [{ ...start, z: 0 }, { ...end, z: 0 }],
    });
    const elementsById = {
      unit: { id: 'unit', name: 'MVHR', type: 'MechanicalVentilation', coordinates: [{ x: 0, y: 0, z: 0 }] },
      // a's start is fixed on the unit; c and the exhaust x sit in one 3-end cluster with it.
      a: ductLine('a', 'supply', { x: 0.01, y: 0 }, { x: 2, y: 0 }),
      b: ductLine('b', 'supply', { x: 2.01, y: 0.01 }, { x: 2, y: 3 }),
      c: ductLine('c', 'supply', { x: 0.055, y: 0 }, { x: 0, y: -3 }),
      x: ductLine('x', 'exhaust', { x: 0.06, y: 0.02 }, { x: 0.06, y: 3 }),
      boiler: { id: 'boiler', name: 'Boiler', type: 'System', coordinates: [{ x: 5, y: 5, z: 0 }] },
      p1: pipeLine('p1', 'primary', { x: 5.02, y: 5 }, { x: 8, y: 5 }),
      p2: pipeLine('p2', 'primary', { x: 8.02, y: 5 }, { x: 8, y: 9 }),
      p3: pipeLine('p3', 'distribution', { x: 8.01, y: 5.01 }, { x: 12, y: 5 }),
    } as unknown as Record<string, Element>;

    expect(planServiceLineEndpointWelds(elementsById, ['a', 'b', 'c', 'x', 'p1', 'p2', 'p3'], 0.05, [])).toEqual([
      { elementId: 'a', vertexIndex: 0, newPosition: { x: 0, y: 0, z: 0 } },
      { elementId: 'b', vertexIndex: 0, newPosition: { x: 2, y: 0, z: 0 } },
      { elementId: 'c', vertexIndex: 0, newPosition: { x: 0, y: 0, z: 0 } },
      { elementId: 'p2', vertexIndex: 0, newPosition: { x: 8, y: 5, z: 0 } },
    ]);
  });
});

describe('connected drag (Alt)', () => {
  const duct = (id: string, a: [number, number], b: [number, number], unit = 'MVHR') => ({
    id, name: id, type: 'MechanicalVentilationDuctwork', duct_type: 'supply', parent_element: unit,
    coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
  });
  // L-run from the unit: a east, b north (the dog-leg), c east again.
  const run = () => ({
    unit: { id: 'unit', name: 'MVHR', type: 'MechanicalVentilation', coordinates: [{ x: 0, y: 0, z: 0 }] },
    a: duct('a', [0, 0], [4, 0]),
    b: duct('b', [4, 0], [4, 3]),
    c: duct('c', [4, 3], [7, 3]),
    wall: { id: 'wall', name: 'Wall', type: 'BuildingElementOpaque', coordinates: [{ x: 4, y: 3, z: 0 }, { x: 4, y: 9, z: 0 }] },
    other: duct('other', [4, 0], [4, -2], 'MVHR 2'),
  }) as unknown as Record<string, Element>;
  const plan = (byId: Record<string, Element>, id: string, delta: { x: number; y: number }) =>
    planConnectedDrag(byId[id]!, findConnectedDragNeighbours(byId[id]!, byId, 2, []), byId, delta);

  it('stretches each neighbour by its shared end and keeps its far end', () => {
    const moved = plan(run(), 'b', { x: 1, y: 0 });
    expect(moved.b!.map(({ x, y }) => [x, y])).toEqual([[5, 0], [5, 3]]);
    expect(moved.a!.map(({ x, y }) => [x, y])).toEqual([[0, 0], [5, 0]]);
    expect(moved.c!.map(({ x, y }) => [x, y])).toEqual([[5, 3], [7, 3]]);
  });

  it('moves a line only along its plan normal, so the dog-leg stays square', () => {
    const moved = plan(run(), 'b', { x: 1, y: 0.7 });
    expect(moved.b!.map(({ x, y }) => [x, y])).toEqual([[5, 0], [5, 3]]);
    expect(moved.a![1]!.y).toBe(0);
  });

  it('never follows across networks or collapses a neighbour', () => {
    const byId = run();
    expect(Object.keys(plan(byId, 'b', { x: 1, y: 0 })).sort()).toEqual(['a', 'b', 'c']);
    // Dragging c down onto a's line would collapse b (4,0)-(4,3): b is left behind.
    expect(plan(byId, 'c', { x: 0, y: -3 }).b).toBeUndefined();
  });

  it('carries the duct ends attached to a dragged unit point', () => {
    const moved = plan(run(), 'unit', { x: -1, y: 2 });
    expect(Object.keys(moved).sort()).toEqual(['a', 'unit']);
    expect(moved.a!.map(({ x, y }) => [x, y])).toEqual([[-1, 2], [4, 0]]);
  });

  it('Alt-dragging a hosted terminal keeps it on its wall, with the duct end following', () => {
    vi.useFakeTimers();
    try {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      const { addFloor, addZone, addElements } = store.getState();
      addFloor('Ground', 2.4);
      addZone({ name: 'Zone', floorArea: 20, height: 2.4, volume: 48 });
      const zoneId = store.getState().zones[0]!.id;
      const [, , terminalId, ductId] = addElements([
        { type: 'BuildingElementOpaque', name: 'Wall', zoneId, height: 2.4, width: 6, area: 14.4, pitch: 90,
          base_height: 0, parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }] },
        { type: 'MechanicalVentilation', name: 'MVHR', vent_type: 'MVHR', coordinates: [{ x: 2, y: 3, z: 0 }] },
        { type: 'MechanicalVentilationTerminal', name: 'Out', terminal_type: 'exhaust', parent_element: 'MVHR',
          host_element: 'Wall', coordinates: [{ x: 2, y: 0, z: 0 }] },
        { type: 'MechanicalVentilationDuctwork', name: 'D', duct_type: 'exhaust', parent_element: 'MVHR', length: 3,
          coordinates: [{ x: 2, y: 3, z: 0 }, { x: 2, y: 0, z: 0 }] },
      ] as never);
      vi.runAllTimers();
      const byId = store.getState().elementsById;
      const terminal = byId[terminalId!]!;
      const historyBefore = store.getState().historyIndex;
      // Dropped off the wall: the terminal reprojects onto it and the duct end lands there too.
      store.getState().commitConnectedPointDrag(terminalId!, [{ x: 4, y: 0.8, z: 0 }], findConnectedDragNeighbours(terminal, byId, 2, []));
      vi.runAllTimers();
      const after = store.getState().elementsById;
      expect(after[terminalId!]!.coordinates[0]).toMatchObject({ x: 4, y: 0 });
      expect(after[ductId!]!.coordinates[1]).toEqual(after[terminalId!]!.coordinates[0]);
      expect(after[ductId!]!.coordinates[0]).toMatchObject({ x: 2, y: 3 });
      expect(store.getState().historyIndex).toBe(historyBefore + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('Alt-dragging an upper-storey unit moves its duct ends in plan and keeps their height', () => {
    vi.useFakeTimers();
    try {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      const { addFloor, addElements } = store.getState();
      addFloor('Ground', 2.5, false, 0);
      const f1 = addFloor('First', 2.5, false, 1);
      const [unitId, ductId] = addElements([
        { type: 'MechanicalVentilation', name: 'MVHR', vent_type: 'MVHR', floorId: f1, coordinates: [{ x: 0, y: 0, z: 1 }] },
        { type: 'MechanicalVentilationDuctwork', name: 'D', duct_type: 'supply', parent_element: 'MVHR', length: 3,
          coordinates: [{ x: 0, y: 0, z: 2.5 }, { x: 3, y: 0, z: 2.5 }] },
      ] as never);
      vi.runAllTimers();
      const state = store.getState();
      const neighbours = findConnectedDragNeighbours(state.elementsById[unitId!]!, state.elementsById, 2, withEffectiveStoreyHeights(state.floors, Object.values(state.elementsById)));
      expect(neighbours).toEqual([{ elementId: ductId, vertexIndex: 0 }]);
      state.commitConnectedPointDrag(unitId!, [{ x: 0, y: 1, z: 1 }], neighbours);
      vi.runAllTimers();
      expect(store.getState().elementsById[ductId!]!.coordinates[0]).toEqual({ x: 0, y: 1, z: 2.5 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('commits the drag and every neighbour as one undo step', () => {
    vi.useFakeTimers();
    try {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      // History entries are the saved CSV, so the wall needs a zone to be exportable.
      store.getState().addZone({ name: 'Zone', floorArea: 20, height: 2.4, volume: 48 });
      const zoneId = store.getState().zones[0]!.id;
      for (const el of Object.values(run())) {
        store.getState().addElement({ ...el, id: undefined, ...(el.type === 'BuildingElementOpaque' ? { zoneId } : {}) } as never);
      }
      vi.runAllTimers();
      const byId = store.getState().elementsById;
      const idOf = (name: string) => Object.values(byId).find((el) => el.name === name)!.id;
      const b = byId[idOf('b')]!;
      const moved = planConnectedDrag(b, findConnectedDragNeighbours(b, byId, 2, []), byId, { x: 1, y: 0 });
      const historyBefore = store.getState().historyIndex;
      store.getState().commitVertexPositionUpdates(Object.entries(moved).flatMap(([elementId, coords]) =>
        coords.map((newPosition, vertexIndex) => ({ elementId, vertexIndex, newPosition }))));
      vi.runAllTimers();
      expect(store.getState().historyIndex).toBe(historyBefore + 1);
      expect((store.getState().elementsById[idOf('a')] as MechanicalVentilationDuctwork).length).toBe(5);
      store.getState().undo();
      expect(store.getState().elementsById[idOf('a')]!.coordinates[1]!.x).toBe(4);
      expect(store.getState().elementsById[idOf('c')]!.coordinates[0]!.x).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('Alt-dragging a wall stretches only connected walls, keeps openings on their host, as one undo step', () => {
    vi.useFakeTimers();
    try {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      const { addFloor, addZone, addElements } = store.getState();
      addFloor('Ground', 2.4);
      addZone({ name: 'Zone', floorArea: 24, height: 2.4, volume: 57.6 });
      const zoneId = store.getState().zones[0]!.id;
      const wall = (name: string, a: [number, number], b: [number, number]) => ({
        type: 'BuildingElementOpaque', name, zoneId, height: 2.4, pitch: 90, base_height: 0, parent_element: null,
        coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
      });
      // U of walls L-M-R (C runs on colinear from M) with a window on L and a ground floor whose
      // corners sit on the junctions.
      const [leftId, middleId, rightId, windowId, floorId, colinearId] = addElements([
        wall('L', [0, 0], [0, 4]),
        wall('M', [0, 4], [6, 4]),
        wall('R', [6, 4], [6, 0]),
        { type: 'BuildingElementTransparent', name: 'Win', zoneId, height: 1.2, width: 1, base_height: 0.9,
          parent_element: 'L', coordinates: [{ x: 0, y: 1, z: 0 }, { x: 0, y: 2, z: 0 }] },
        { type: 'BuildingElementGround', name: 'Floor', zoneId, pitch: 180,
          coordinates: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 4, z: 0 }, { x: 6, y: 4, z: 0 }, { x: 6, y: 0, z: 0 }] },
        wall('C', [6, 4], [9, 4]),
      ] as never);
      vi.runAllTimers();
      const byId = store.getState().elementsById;
      const middle = byId[middleId!]!;
      const neighbours = findConnectedDragNeighbours(middle, byId, 2, []);
      // Only walls follow: not the window (a building element too), the floor polygon, or colinear C.
      expect(neighbours.map(({ elementId }) => elementId).sort()).toEqual([leftId, rightId].sort());
      expect(findConnectedDragNeighbours(byId[windowId!]!, byId, 2, [])).toEqual([]);
      expect(getHoverHintText({ kind: 'body', dragging: false, connected: neighbours.length > 0 })).toBe('Drag to move · Alt: move connected');

      // A neighbour that would reverse is left behind, like one that would collapse.
      expect(Object.keys(planConnectedDrag(middle, neighbours, byId, { x: 0, y: -5 }))).toEqual([middleId]);
      // Off-normal drag: only the outward (y) part applies.
      const moved = planConnectedDrag(middle, neighbours, byId, { x: 0.4, y: 1 });
      const historyBefore = store.getState().historyIndex;
      store.getState().commitVertexPositionUpdates(Object.entries(moved).flatMap(([elementId, coords]) =>
        coords.map((newPosition, vertexIndex) => ({ elementId, vertexIndex, newPosition }))));
      vi.runAllTimers();
      const after = store.getState().elementsById;
      const xy = (id: string) => after[id]!.coordinates.map(({ x, y }) => [x, y]);
      expect(xy(middleId!)).toEqual([[0, 5], [6, 5]]);
      expect(xy(leftId!)).toEqual([[0, 0], [0, 5]]); // far end fixed
      expect(xy(rightId!)).toEqual([[6, 5], [6, 0]]);
      expect((after[leftId!] as { width?: number }).width).toBeCloseTo(5);
      // The window keeps its place along the stretched wall (t = 0.375) and its length.
      const [w0, w1] = after[windowId!]!.coordinates;
      expect([w0!.x, w1!.x, (w0!.y + w1!.y) / 2, w1!.y - w0!.y]).toEqual([0, 0, 1.875, 1]);
      expect(xy(colinearId!)).toEqual([[6, 4], [9, 4]]);
      expect(after[floorId!]!.coordinates).toEqual(byId[floorId!]!.coordinates);
      expect(store.getState().historyIndex).toBe(historyBefore + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('T-junction walls', () => {
    const lineWall = (id: string, type: string, a: [number, number], b: [number, number], z = 0) =>
      ({ id, name: id, type, coordinates: [{ x: a[0], y: a[1], z }, { x: b[0], y: b[1], z }] });
    // External wall `host` (x = 0) with two internal stems running east from its span, a party
    // wall T-ing in, a wall at its corner, an upper-storey wall over its span and a colinear one.
    const tee = () => ({
      host: lineWall('host', 'BuildingElementOpaque', [0, 0], [0, 10]),
      s1: lineWall('s1', 'BuildingElementAdjacentConditionedSpace', [0, 3], [4, 3]),
      s2: lineWall('s2', 'BuildingElementAdjacentConditionedSpace', [5, 6], [0.004, 6]),
      party: lineWall('party', 'BuildingElementPartyWall', [0, 8], [3, 8]),
      corner: lineWall('corner', 'BuildingElementOpaque', [0, 10], [6, 10]),
      upper: lineWall('upper', 'BuildingElementAdjacentConditionedSpace', [0, 4], [3, 4], 2.5),
      colinear: lineWall('colinear', 'BuildingElementOpaque', [0, 9], [0, 12]),
    }) as unknown as Record<string, Element>;
    const neighboursOf = (byId: Record<string, Element>, id: string) =>
      findConnectedDragNeighbours(byId[id]!, byId, 2, []);

    it('Alt-dragging a wall carries the stems whose end lies on its span, far ends fixed', () => {
      const byId = tee();
      const neighbours = neighboursOf(byId, 'host');
      expect(neighbours).toEqual([
        { elementId: 's1', vertexIndex: 0 },
        { elementId: 's2', vertexIndex: 1 },
        { elementId: 'party', vertexIndex: 0 },
        { elementId: 'corner', vertexIndex: 0 },
      ]);
      const moved = planConnectedDrag(byId.host!, neighbours, byId, { x: -1, y: 0.5 });
      const xy = (id: string) => moved[id]!.map(({ x, y }) => [x, y]);
      expect(xy('host')).toEqual([[-1, 0], [-1, 10]]);
      expect(xy('s1')).toEqual([[-1, 3], [4, 3]]);
      expect(xy('s2')).toEqual([[5, 6], [-0.996, 6]]);
      expect(xy('party')).toEqual([[-1, 8], [3, 8]]);
      // Every T-end is still on the moved wall.
      const after = { ...byId, ...Object.fromEntries(Object.entries(moved).map(([id, coordinates]) => [id, { ...byId[id]!, coordinates }])) };
      for (const id of ['s1', 's2', 'party']) expect(getWallSupportedSnappedVertices(after[id]!, after).size).toBe(1);
      // A stem that would collapse or reverse is left behind.
      expect(Object.keys(planConnectedDrag(byId.host!, neighbours, byId, { x: 3.5, y: 0 })).sort()).toEqual(['corner', 'host', 's1', 's2']); // party (far end x = 3) would reverse
    });

    it('a wall whose only connections are T-stems offers move connected', () => {
      const byId = tee();
      delete byId.corner;
      expect(getHoverHintText({ kind: 'body', dragging: false, connected: neighboursOf(byId, 'host').length > 0 }))
        .toBe('Drag to move · Alt: move connected');
    });

    it('a lone stem offers move connected; Alt-dragging it slides its T-end along the host, which stays put', () => {
      const byId = tee();
      const neighbours = neighboursOf(byId, 's1');
      expect(neighbours).toEqual([{ elementId: 's1', vertexIndex: 0 }]);
      expect(getHoverHintText({ kind: 'body', dragging: false, connected: neighbours.length > 0 })).toBe('Drag to move · Alt: move connected');
      const moved = planConnectedDrag(byId.s1!, neighbours, byId, { x: 0.3, y: 1.2 });
      expect(Object.keys(moved)).toEqual(['s1']);
      expect(moved.s1!.map(({ x, y }) => [x, y])).toEqual([[0, 4.2], [4, 4.2]]);
    });

    it('a skewed stem dragged 1 m keeps its T-end exactly on the host and its angle', () => {
      const rad = (5 * Math.PI) / 180;
      const byId = {
        host: lineWall('host', 'BuildingElementOpaque', [0, 0], [0, 10]),
        stem: lineWall('stem', 'BuildingElementAdjacentConditionedSpace', [0, 3], [4 * Math.cos(rad), 3 + 4 * Math.sin(rad)]),
      } as unknown as Record<string, Element>;
      const neighbours = neighboursOf(byId, 'stem');
      expect(neighbours).toEqual([{ elementId: 'stem', vertexIndex: 0 }]);
      // 1 m along the stem's normal.
      const [p0, p1] = planConnectedDrag(byId.stem!, neighbours, byId, { x: -Math.sin(rad), y: Math.cos(rad) }).stem!;
      expect(Math.abs(p0!.x)).toBeLessThan(1e-9);
      expect(Math.atan2(p1!.y - p0!.y, p1!.x - p0!.x)).toBeCloseTo(rad, 12);
      expect(p1!.x).toBeCloseTo(4 * Math.cos(rad) - Math.sin(rad), 12); // the far end only translates
    });

    it('squaring a stem keeps its exact corner and moves its T-end', () => {
      vi.useFakeTimers();
      try {
        const store = createGeometryStore({ defaultDefaultsPath: null });
        const wall = (name: string, a: [number, number], b: [number, number]) => ({
          type: 'BuildingElementOpaque', name, height: 2.4, pitch: 90, base_height: 0, parent_element: null,
          coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
        });
        const [, stemId] = store.getState().addElements([
          wall('Host', [0, 0], [0, 10]),
          wall('Stem', [0, 3], [4, 3.1]), // T on Host at p1, corner with Return at p2
          wall('Return', [4, 3.1], [4, 8]),
        ] as never);
        vi.runAllTimers();
        store.getState().rightAlignSelectedElements([stemId!], 5);
        const [p1, p2] = store.getState().elementsById[stemId!]!.coordinates;
        expect([p2!.x, p2!.y]).toEqual([4, 3.1]);
        expect(p1!.y).toBeCloseTo(3.1, 12);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe('placedDrawPoint', () => {
  it('rounds a free click to the 0.01 m grid and never moves a snapped one', () => {
    expect(placedDrawPoint({ point: { x: 1.23456, y: -0.004 }, geometrySnap: false })).toEqual({ x: 1.23, y: -0 });
    expect(placedDrawPoint({ point: { x: 1.23456, y: 2.0001 }, geometrySnap: true })).toEqual({ x: 1.23456, y: 2.0001 });
  });
});

describe('getNearbySnapWallSegments', () => {
  it('returns the segments a whole-bounding-box index returned near the point, in the same order', () => {
    let seed = 7;
    const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const coord = () => Math.round((rand() * 40 - 20) * 4) / 4 + (rand() < 0.3 ? rand() * 0.01 : 0);
    const half = () => Math.round(coord() * 2) / 2;
    const segments: SnapWallSegmentTarget[] = Array.from({ length: 300 }, (_, order) => {
      const kind = order % 6;
      const A = kind === 4 ? { x: half(), y: half() } : { x: coord(), y: coord() };
      const d = half() || 0.5;
      const B = kind === 0 ? { x: A.x, y: coord() } // vertical
        : kind === 1 ? { x: coord(), y: A.y } // horizontal
        : kind === 2 ? { ...A } // zero length
        : kind === 3 ? { x: A.x + rand() * 0.01, y: A.y - rand() * 0.01 } // very short
        : kind === 4 ? { x: A.x + d, y: A.y + (rand() < 0.5 ? d : -d) } // 45 degrees through cell corners
        : { x: coord(), y: coord() };
      return { elementId: `e${order}`, elementName: `e${order}`, order, A, B };
    });
    const cache = buildGeometrySnapCacheFromTargets([], segments);
    const cell = (v: number) => Math.floor(v / 0.5);
    const segmentCells = segments.map((segment) => ({
      segment,
      x: [cell(Math.min(segment.A.x, segment.B.x)), cell(Math.max(segment.A.x, segment.B.x))] as const,
      y: [cell(Math.min(segment.A.y, segment.B.y)), cell(Math.max(segment.A.y, segment.B.y))] as const,
    }));
    const distSq = (p: { x: number; y: number }, { A, B }: SnapWallSegmentTarget) => {
      const vx = B.x - A.x; const vy = B.y - A.y; const v2 = vx * vx + vy * vy;
      const t = v2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - A.x) * vx + (p.y - A.y) * vy) / v2));
      return (p.x - A.x - t * vx) ** 2 + (p.y - A.y - t * vy) ** 2;
    };
    // Mismatches are collected and checked once: 12,000 separate expect calls, and an oracle
    // that walked every segment in every query cell, were most of the test's time, which a
    // loaded machine stretched past the 20 s timeout.
    const orders = (list: readonly SnapWallSegmentTarget[]) => list.map((s) => s.order);
    const failures: string[] = [];
    for (let i = 0; i < 4000; i += 1) {
      const tolerance = [0.05, 0.3, 1.2, 0.25, 0.5][i % 5]!;
      // Half the queries land within tolerance of a random segment, the rest anywhere.
      const seg = segments[Math.floor(rand() * segments.length)]!;
      const t = rand();
      const point = i % 2 === 0 ? { x: coord(), y: coord() } : {
        x: seg.A.x + t * (seg.B.x - seg.A.x) + (rand() * 2 - 1) * tolerance * 0.7,
        y: seg.A.y + t * (seg.B.y - seg.A.y) + (rand() * 2 - 1) * tolerance * 0.7,
      };
      // The previous index: every segment in every cell of its bounding box, read cell by cell
      // (x outer, y inner) and each segment once. A segment is first met in the lowest cell of
      // the overlap of its box and the query's, so that cell, then the segment's order, gives
      // the old result order, with each segment visited once per query.
      const qx = [cell(point.x - tolerance), cell(point.x + tolerance)] as const;
      const qy = [cell(point.y - tolerance), cell(point.y + tolerance)] as const;
      const expected = segmentCells
        .filter(({ x, y }) => x[0] <= qx[1] && x[1] >= qx[0] && y[0] <= qy[1] && y[1] >= qy[0])
        .map(({ segment, x, y }) => ({ segment, firstX: Math.max(x[0], qx[0]), firstY: Math.max(y[0], qy[0]) }))
        .sort((a, b) => a.firstX - b.firstX || a.firstY - b.firstY || a.segment.order - b.segment.order)
        .map(({ segment }) => segment);
      const near = (list: readonly SnapWallSegmentTarget[]) => list.filter((s) => distSq(point, s) <= tolerance * tolerance + 1e-12);
      const actual = getNearbySnapWallSegments(cache, point, tolerance);
      // A point on the segment always queries a cell that holds it.
      const onSegment = { x: seg.A.x + t * (seg.B.x - seg.A.x), y: seg.A.y + t * (seg.B.y - seg.A.y) };
      if (!getNearbySnapWallSegments(cache, onSegment, 0).includes(seg)) failures.push(`query ${i}: on-segment point misses e${seg.order}`);
      // The same segments within tolerance, by order.
      const nearActual = orders(near(actual)).join();
      const nearExpected = orders(near(expected)).join();
      if (nearActual !== nearExpected) failures.push(`query ${i}: near ${nearActual} != ${nearExpected}`);
      // Every candidate the old index also gave keeps its old relative order.
      const inExpected = new Set(expected);
      const inActual = new Set(actual);
      const sharedActual = orders(actual.filter((s) => inExpected.has(s))).join();
      const sharedExpected = orders(expected.filter((s) => inActual.has(s))).join();
      if (sharedActual !== sharedExpected) failures.push(`query ${i}: order ${sharedActual} != ${sharedExpected}`);
    }
    expect(failures).toEqual([]);
  });

  it('indexes a long diagonal wall by the cells it crosses', () => {
    const wall: SnapWallSegmentTarget = { elementId: 'w', elementName: 'w', order: 0, A: { x: 0, y: 0 }, B: { x: 3000, y: 3000 } };
    const cache = buildGeometrySnapCacheFromTargets([], [wall]);
    expect(cache.spatialIndex!.wallBuckets.size).toBeLessThan(20_000);
    expect(getNearbySnapWallSegments(cache, { x: 1500.1, y: 1499.9 }, 0.2)).toEqual([wall]);
  });
});

describe('vertex coincidence over many elements', () => {
  it('finds what a scan of every element finds, in element order', () => {
    let seed = 13;
    const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    // Ends on a coarse grid, some nudged across the 5 mm tolerance and its bucket edges.
    const v = () => Math.round(rand() * 20) * 0.5 + (rand() < 0.4 ? (rand() - 0.5) * 0.012 : 0);
    const types = ['BuildingElementOpaque', 'BuildingElementTransparent', 'WaterPipework', 'ThermalBridgeLinear'];
    const elementsById: Record<string, Element> = {};
    for (let i = 0; i < 300; i += 1) {
      const z = rand() < 0.5 ? 0 : 1;
      elementsById[`e${i}`] = {
        id: `e${i}`, name: `e${i}`, type: types[i % types.length],
        coordinates: Array.from({ length: i % 5 === 0 ? 3 : 2 }, () => ({ x: v(), y: v(), z })),
      } as Element;
    }
    const elements = Object.values(elementsById);
    for (const element of elements) {
      const exact = [...getExactSnappedVertices(element, elementsById)];
      const expected = element.coordinates!.flatMap((coord, index) =>
        elements.some((other) => other.id !== element.id
          && (!['BuildingElementOpaque', 'BuildingElementTransparent'].includes(element.type) || ['BuildingElementOpaque', 'BuildingElementTransparent'].includes(other.type))
          && (element.type !== 'WaterPipework' || other.type === 'WaterPipework')
          && other.coordinates!.some((q) => pointsConnected(element, coord, other, q))) ? [index] : []);
      expect(exact.sort()).toEqual(expected);
      for (const [index, coord] of element.coordinates!.entries()) {
        expect(findConnectedElementsAtVertex(element, index, elementsById)).toEqual(
          elements.filter((other) => other.id !== element.id && other.coordinates!.some((q) => pointsConnected(element, coord, other, q))));
      }
    }
  });
});

describe('resolveDrawSnapPoint with a plan corner', () => {
  const wall = { id: 'w', type: 'BuildingElementOpaque', name: 'Wall', coordinates: [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }] };
  const elementsById = { w: wall } as unknown as Record<string, Element>;
  const draw = (
    mouse: [number, number],
    plan: [number, number],
    options: Partial<Parameters<typeof resolveDrawSnapPoint>[0]> = {},
  ) => {
    const { point, snap } = resolveDrawSnapPoint({
      mouseWorld: { x: mouse[0], y: mouse[1] },
      lastPoint: null,
      elementsById,
      snapCache: buildGeometrySnapCache(elementsById),
      excludeElementId: '__draw__',
      snapTol: 0.1,
      orthogonalModifierHeld: false,
      angleTolDeg: 2,
      planCorner: { point: { x: plan[0], y: plan[1] }, lines: [] },
      ...options,
    });
    const round = (value: number) => Math.round(value * 1e6) / 1e6;
    return [snap?.kind, round(point.x), round(point.y)];
  };

  it('takes a drawn corner, then a drawn wall level with the plan corner, then the plan corner', () => {
    expect(draw([0.06, 0.06], [0.08, 0.08])).toEqual(['corner', 0, 0]);
    // The pointer is past the drawn corner's own reach; the plan corner is that same corner.
    expect(draw([0.15, 0.02], [0.03, 0.02])).toEqual(['corner', 0, 0]);
    expect(draw([5.1, 0.1], [5, 0.04])).toEqual(['parent-edge', 5, 0]);
    expect(draw([5.1, 0.1], [5.004, 0.2])).toEqual(['plan-corner', 5, 0.2]);
  });

  it('beats the square foot and 0/90 degrees, and keeps a wall within 2 cm of square square', () => {
    expect(draw([5.05, 0.05], [5.2, 0.12], { lastPoint: { x: 5, y: 4 } })).toEqual(['plan-corner', 5.2, 0.12]);
    expect(draw([2, 3.9], [2.1, 3.95], { lastPoint: { x: 2, y: 8 } })).toEqual(['plan-corner', 2.1, 3.95]);
    expect(draw([2, 3.9], [2.015, 3.95], { lastPoint: { x: 2, y: 8 } })).toEqual(['plan-corner', 2, 3.95]);
    expect(draw([5, 0.1], [5.015, 0.03], { lastPoint: { x: 5, y: 4 } })).toEqual(['parent-edge', 5, 0]);
    expect(draw([2, 3.9], [2.015, 3.95], { lastPoint: { x: 2, y: 8 }, snapAngles: false })).toEqual(['plan-corner', 2.02, 3.95]);
  });

  it('ends a level line level on a slanted wall', () => {
    const slanted = { ...wall, coordinates: [{ x: 5, y: -2, z: 0 }, { x: 5.8, y: 2, z: 0 }] };
    const only = { w: slanted } as unknown as Record<string, Element>;
    const level = { lastPoint: { x: 0, y: 0 }, elementsById: only, snapCache: buildGeometrySnapCache(only) };
    expect(draw([5.45, 0.05], [5.41, 0.01], level)).toEqual(['parent-edge', 5.4, 0]);
  });

  it('keeps an opening on its wall, level with the plan corner', () => {
    expect(draw([5.1, 0.05], [5, 0.2], { staysOnWall: true })).toEqual(['parent-edge', 5, 0]);
    expect(draw([5.1, 2], [5, 2.1], { staysOnWall: true })).toEqual([undefined, 5.1, 2]);
  });

  it('does not end a line on the corner it starts from', () => {
    expect(draw([2.1, 3.1], [2, 3], { lastPoint: { x: 2, y: 3 } })).toEqual([undefined, 2.1, 3.1]);
  });

  it('stops an axis-locked line level with a plan corner that is on its way', () => {
    const locked = { lastPoint: { x: 2, y: 8 }, orthogonalModifierHeld: true };
    expect(draw([2.1, 3.9], [2.015, 3.95], locked)).toEqual(['plan-corner', 2, 3.95]);
    expect(draw([2.1, 3.9], [2.15, 3.95], locked)).toEqual(['ortho-lock', 2, 3.9]);
    expect(draw([2.1, 3.9], [2.015, 3.9537], locked)).toEqual(['plan-corner', 2, 3.95]);
  });

  it('ignores every target with the no-snap key held, and still locks the axis', () => {
    expect(draw([0.06, 0.06], [0.08, 0.08], { ignoreSnaps: true })).toEqual([undefined, 0.06, 0.06]);
    expect(draw([0.06, 0.06], [0.08, 0.08], { ignoreSnaps: true, lastPoint: { x: 0, y: 4 }, orthogonalModifierHeld: true }))
      .toEqual([undefined, 0, 0.06]);
  });

  it('leaves out what its switch turns off', () => {
    const noPlan = { planCorner: null };
    // The corner is off; the wall it belongs to still has its edge.
    expect(draw([0.05, 0.05], [0, 0], { ...noPlan, snapCorners: false })).toEqual(['parent-edge', 0.05, 0]);
    expect(draw([5.05, 0.05], [0, 0], { ...noPlan, snapAngles: false, lastPoint: { x: 5, y: 4 } })).toEqual(['parent-edge', 5.05, 0]);
    expect(draw([4, 5.1], [0, 0], { ...noPlan, snapAngles: false, lastPoint: { x: 0, y: 5 } })).toEqual([undefined, 4, 5.1]);
  });
});

describe('snapsAcrossStoreys', () => {
  const at = (z: number, fields: Record<string, unknown>) => elementFixture({
    coordinates: [{ x: 0, y: 0, z }, { x: 4, y: 0, z }], ...fields,
  } as ElementFixtureFields) as Element;
  const targets = (z: number) => ({
    wall: at(z, { type: 'BuildingElementOpaque', pitch: 90 }),
    window: at(z, { type: 'BuildingElementTransparent', pitch: 90 }),
    roof: at(z, { type: 'BuildingElementOpaque', pitch: 35, coordinates: [{ x: 0, y: 0, z }, { x: 4, y: 0, z }, { x: 4, y: 3, z }] }),
  });
  /** The kinds on storey `z` that the subject, drawn on `storey`, snaps to. */
  const taken = (subject: SnapSubject, storey: number, z: number) =>
    Object.entries(targets(z)).filter(([, target]) => snapsAcrossStoreys(subject, target, storey)).map(([kind]) => kind);
  const every = ['wall', 'window', 'roof'];

  it('takes everything on the storey it is drawn on', () => {
    for (const subject of ['label', 'fabric', 'opening', 'junction', 'object'] as const) expect(taken(subject, 1, 1)).toEqual(every);
  });

  it.each([
    ['label', []], ['object', []], ['fabric', ['wall']], ['opening', ['wall', 'window']], ['junction', every],
  ] as const)('%s takes of the storey below only what it lines up with', (subject, kinds) => {
    expect(taken(subject, 1, 0)).toEqual(kinds);
    expect(taken(subject, 2, 0)).toEqual([]);
  });

  it('takes the hosts that a finder finds on any storey: roofs for a panel or rooflight, windows for shading', () => {
    expect(taken(snapSubject('OnSiteGeneration'), 0, 1)).toEqual(['roof']);
    expect(taken(snapSubject('BuildingElementTransparent', true), 0, 2)).toEqual(['roof']);
    expect(taken(snapSubject('WindowShading'), 0, 1)).toEqual(['window']);
    // A line window's or a door's wall, a fan's and a vent's are found on the storey drawn on only.
    for (const subject of [snapSubject('BuildingElementTransparent'), snapSubject('BuildingElementOpaque', false, true), snapSubject('MechanicalVentilation'), snapSubject('Vents')]) {
      expect(taken(subject, 0, 1)).toEqual([]);
    }
  });

  it('takes the walls above only below ground, where the basement is drawn under them', () => {
    expect(taken('fabric', -1, 0)).toEqual(['wall']);
    expect(taken('fabric', 0, 1)).toEqual([]);
    expect(taken('fabric', 0, 2)).toEqual([]);
  });
});
