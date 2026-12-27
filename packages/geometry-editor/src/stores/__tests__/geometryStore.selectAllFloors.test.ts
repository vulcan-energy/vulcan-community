// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Select all (Cmd/Ctrl+A) takes every element on every storey, not only the storey the canvas shows:
// a turn, a nudge or a delete of the house then takes all of it. A bungalow with a room in its roof
// (the room is storey 1), with a space label on each storey.

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Element } from '../../geometry/types';
import { createGeometryStore } from '../geometryStore';
import { drawRoofPart, roofParameters, roofRefitOffered, type RoofParameters } from '../../lib/roofPart';
import { getHemieBundle } from '../../lib/hemieBundles';
import { isPointInPolygon2D } from '../../lib/pointInPolygon';
import { getElementCanvasFloorZValue } from '../../lib/elementCanvasFloor';
import { deleteChosenWithUndo } from '../../lib/deletionSet';
import { movableSelection } from '../../lib/developmentContextShading';
import { useKeyboardShortcuts, type UseKeyboardShortcutsDeps } from '../../hooks/useKeyboardShortcuts';
import { registerFakeFabricPresets } from '../../lib/__tests__/fakeFabricPresets';

registerFakeFabricPresets();

const wall = (name: string, a: [number, number], b: [number, number]) => ({
  name, type: 'BuildingElementOpaque', parent_element: null,
  coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
  width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0,
}) as unknown as Element;
const ROOM: RoofParameters = { level: 0, at: { x: 5, y: 3 }, use: 'room', maxCeilingHeight: 2.1, kneeWallHeight: 1.1, edges: { West: 'gable', East: 'gable' }, roomLength: 6, roomPosition: 'West' };

const bungalow = () => {
  const store = createGeometryStore();
  store.getState().addZone({ name: 'Zone 1', floorArea: 60, height: 2.5, volume: 150 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements([
    wall('Front', [0, 0], [10, 0]), wall('East', [10, 0], [10, 6]), wall('Rear', [10, 6], [0, 6]), wall('West', [0, 6], [0, 0]),
    {
      name: 'Ground Floor', type: 'BuildingElementGround', parent_element: null, floor_type: 'Slab_no_edge_insulation', pitch: 180,
      coordinates: [[0, 0], [10, 0], [10, 6], [0, 6]].map(([x, y]) => ({ x: x!, y: y!, z: 0 })), area: 1, perimeter: 1,
    } as unknown as Element,
  ].map((e) => ({ ...e, zoneId })) as never);
  const drawn = drawRoofPart(store.getState(), ROOM);
  if ('problem' in drawn) throw new Error(drawn.problem);
  const ring = (x0: number, x1: number, z: number) => [[x0, 0.5], [x1, 0.5], [x1, 5.5], [x0, 5.5]].map(([x, y]) => ({ x: x!, y: y!, z }));
  store.getState().addSpaceLabel({ zoneId, room_type: 'living_room', coordinates: ring(0.5, 9.5, 0) });
  store.getState().addSpaceLabel({ zoneId, room_type: 'bedroom', coordinates: ring(0.5, 5.5, 1) });
  // A panel on the front slope, linked to it as the draw tool links it.
  store.getState().addElements([{
    name: 'PV 1', type: 'OnSiteGeneration', generation_type: 'PhotovoltaicSystem', parent_element: null, zoneId,
    coordinates: [[1, 0.5], [4, 0.5], [4, 1.5], [1, 1.5]].map(([x, y]) => ({ x: x!, y: y!, z: 1 })), width: 3, height: 1, peak_power: 1,
  }] as never);
  const pv = Object.values(store.getState().elementsById).find((e) => e.name === 'PV 1')!;
  store.getState().updateElement(pv.id, { coordinates: pv.coordinates.map((q) => ({ ...q })) });
  return store;
};
type Store = ReturnType<typeof bungalow>;

const storeys = (store: Store, ids: readonly string[]) => [...new Set(ids.map((id) => getElementCanvasFloorZValue(store.getState().elementsById[id]!, store.getState().floors)))].sort();
const roofFitted = (store: Store) => {
  const all = Object.values(store.getState().elementsById);
  const anchors = all.filter((e) => getHemieBundle(e)?.kind === 'roof' && roofParameters(e));
  return anchors.length > 0 && anchors.every((anchor) => !roofRefitOffered(anchor, all));
};
// The panel's roof (`_pvHostRoofId`), and whether the panel's centre is on that roof's plan.
const pvOnRoof = (store: Store) => {
  const pv = Object.values(store.getState().elementsById).find((e) => e.name === 'PV 1')!;
  const host = store.getState().elementsById[(pv as unknown as { _pvHostRoofId?: string })._pvHostRoofId ?? '']!;
  const c = pv.coordinates;
  return { host: host?.name, on: !!host && isPointInPolygon2D({ x: c.reduce((t, q) => t + q.x, 0) / c.length, y: c.reduce((t, q) => t + q.y, 0) / c.length }, host.coordinates) };
};
const issues = (store: Store) => store.getState().modelChecks().issues.map((check) => check.message);
const points = (store: Store) => ({
  elements: Object.fromEntries(Object.values(store.getState().elementsById).map((e) => [e.id, e.coordinates.map((q) => [q.x, q.y])])),
  labels: Object.fromEntries(store.getState().spaceLabelIds.map((id) => [id, store.getState().spaceLabelsById[id]!.coordinates.map((q) => [q.x, q.y])])),
});
// Every point of `after` is `to` of the same point of `before` (a ring may start at another corner, as a mirror keeps a turn).
const movedBy = (before: Record<string, number[][]>, after: Record<string, number[][]>, to: (q: number[]) => number[]) =>
  Object.keys(before).every((id) => before[id]!.every((q) => {
    const want = to(q);
    return after[id]!.some((p) => Math.hypot(p[0]! - want[0]!, p[1]! - want[1]!) < 0.01);
  }));

// The canvas's keys, wired to the store as the canvas wires them (`GeometryCanvas`).
const keys = (store: Store) => {
  const deps = (): UseKeyboardShortcutsDeps => {
    const s = store.getState();
    return {
      setSelection: s.setSelection, clearElementSelection: s.clearElementSelection, selectAllElements: s.selectAllElements,
      setMarqueeSelection: vi.fn(), drawMode: 'none', drawElementType: 'BuildingElementOpaque', setDrawMode: vi.fn(), setDrawPoints: vi.fn(),
      setDrawCursor: vi.fn(), setRoomWalls: vi.fn(), setRoomWallElements: vi.fn(), setOrthogonalRoomStart: vi.fn(), setOrthogonalRoomEnd: vi.fn(),
      resetDrawing: vi.fn(), undo: s.undo, redo: s.redo, selection: s.selection,
      selectedElementIds: s.selectedElementIds, elementsById: s.elementsById, updateElement: s.updateElement, moveSelectedElements: s.moveSelectedElements,
      hoverPoint: null, setHoverPoint: vi.fn(), selectedVertex: null, setSelectedVertex: vi.fn(), setScale: vi.fn(), setPanOffset: vi.fn(),
      setZenMode: vi.fn(), fitToView: vi.fn(),
      deleteSelection: () => deleteChosenWithUndo(store, store.getState().selectedElementIds, {
        plotOf: () => null, after: () => { store.getState().clearElementSelection(); store.getState().setSelection(null); },
      }),
      deleteElementWithUndo: vi.fn(),
    } as unknown as UseKeyboardShortcutsDeps;
  };
  const hook = renderHook(() => useKeyboardShortcuts(deps()));
  return (key: string, init: KeyboardEventInit = {}) => act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init }));
    hook.rerender();
  });
};

describe('select all takes every storey', () => {
  it.each([0, 1])('Cmd+A on storey %s selects every element of the house and stays on that storey', (storey) => {
    const store = bungalow();
    store.getState().setCurrentFloorZ(storey);
    const press = keys(store);
    press('a', { metaKey: true });
    const { selectedElementIds, elementIds, currentFloorZ } = store.getState();
    expect([...selectedElementIds].sort()).toEqual([...elementIds].sort());
    expect(storeys(store, selectedElementIds)).toEqual([0, 1]);
    expect(currentFloorZ).toBe(storey);
  });

  it('Cmd+A on the room storey, then Rotate 90° clockwise, turns every storey and its labels, with no new run error', () => {
    const store = bungalow();
    store.getState().setCurrentFloorZ(1);
    expect(roofFitted(store)).toBe(true);
    const pvBefore = pvOnRoof(store);
    expect(pvBefore.on).toBe(true);
    const errorsBefore = issues(store);
    const before = points(store);
    keys(store)('a', { metaKey: true });
    // The panel's Rotate (`MultiSelectPanel` handleRotate): the selection, 90° clockwise, about its centre.
    store.getState().rotateSelectedElements(store.getState().selectedElementIds, 90);
    const xs = Object.values(before.elements).flat().map((q) => q[0]!);
    const ys = Object.values(before.elements).flat().map((q) => q[1]!);
    const [cx, cy] = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    const turn = (q: number[]) => [cx + (q[1]! - cy), cy - (q[0]! - cx)];
    const after = points(store);
    expect(movedBy(before.elements, after.elements, turn)).toBe(true);
    expect(movedBy(before.labels, after.labels, turn)).toBe(true);
    expect(issues(store).filter((message) => !errorsBefore.includes(message))).toEqual([]);
    // The roof stays fitted (no Refit), and the panel stays on its roof.
    expect(roofFitted(store)).toBe(true);
    expect(pvOnRoof(store)).toEqual(pvBefore);
  });

  it('Cmd+A, then an arrow key, moves every storey and its labels one step', () => {
    const store = bungalow();
    const press = keys(store);
    const before = points(store);
    press('a', { ctrlKey: true });
    press('ArrowRight');
    const after = points(store);
    const step = after.elements[store.getState().elementIds[0]!]![0]![0]! - before.elements[store.getState().elementIds[0]!]![0]![0]!;
    expect(step).toBeGreaterThan(0);
    expect(movedBy(before.elements, after.elements, (q) => [q[0]! + step, q[1]!])).toBe(true);
    expect(movedBy(before.labels, after.labels, (q) => [q[0]! + step, q[1]!])).toBe(true);
    // The nudge takes what the canvas moves (`movableSelection`): all of it.
    expect(movableSelection(store.getState().selectedElementIds, store.getState().elementsById)).toHaveLength(store.getState().elementIds.length);
  });

  it('Cmd+A, then Delete, deletes the whole house, and one undo brings it all back', () => {
    const store = bungalow();
    const press = keys(store);
    const before = points(store);
    const beforeByName = Object.fromEntries(Object.values(store.getState().elementsById).map((e) => [e.name, before.elements[e.id]]));
    press('a', { metaKey: true });
    press('Delete');
    expect(store.getState().elementIds).toEqual([]);
    press('z', { metaKey: true });
    // Undo brings back each element where it was.
    const byName = (p: ReturnType<typeof points>, s: Store) => Object.fromEntries(Object.values(s.getState().elementsById).map((e) => [e.name, p.elements[e.id]]));
    expect(byName(points(store), store)).toEqual(beforeByName);
    expect(points(store).labels).toEqual(before.labels);
  });

  it('Escape after Cmd+A clears the selection', () => {
    const store = bungalow();
    const press = keys(store);
    press('a', { metaKey: true });
    press('Escape');
    expect(store.getState().selectedElementIds).toEqual([]);
  });
});
