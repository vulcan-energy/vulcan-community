// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import fhsSchema from '../../../../../data/schemas/input_fhs.schema.json';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { ElementCreator } from '../ElementCreator';
import { registerFakeFabricPresets } from '../../lib/__tests__/fakeFabricPresets';
import { asOlderWriter } from '../../lib/__tests__/olderWriter';
import { withWriterRow } from '../../geometry/io/openFixes';
import { currentUndoToast } from '../../lib/undoToast';
import { deriveZoneProperties, getCumulativeBaseHeightsByFloorId, getStrictStoreyHeight, withEffectiveStoreyHeights } from '../../lib/zoneDerivation';
import { groundFloorBase } from '../../lib/groundFloorBase';
import { drawHemieBundle, getHostSplit } from '../../lib/hemieBundles';
import type { BuildingElementOpaque } from '../../geometry/types';
import { storeyOfPoints } from '../../lib/suspendedFloorGeometry';
import { wallShapeCommit, wallShapePatch } from '../../lib/wallShapePatch';
import { FLOOR_STACK_WARNING_FIELD_KEY, validateElementCore } from '../../geometry/validation/validateElement';

registerFakeFabricPresets();
beforeAll(async () => {
  configureGeometrySchemaAssetSource({ loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhsSchema : coreSchema) });
  await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
});
afterAll(() => resetGeometrySchemaAssetsForTests());
afterEach(cleanup);

type Store = ReturnType<typeof createGeometryStore>;
type XY = [number, number];
const wall = (name: string, a: XY, b: XY, z: number, extra: Record<string, unknown> = {}) => ({
  type: 'BuildingElementOpaque', name, pitch: 90, height: 2.5, width: Math.hypot(b[0] - a[0], b[1] - a[1]), area: 10,
  base_height: 2.5 * z, parent_element: null, coordinates: [{ x: a[0], y: a[1], z }, { x: b[0], y: b[1], z }], ...extra,
});
const square = (z: number, x0: number, x1: number) => [{ x: x0, y: 0, z }, { x: x1, y: 0, z }, { x: x1, y: 4, z }, { x: x0, y: 4, z }];
const box = (z: number, x0: number, x1: number, tag: string) => [
  wall(`${tag}${z} S`, [x0, 0], [x1, 0], z), wall(`${tag}${z} E`, [x1, 0], [x1, 4], z),
  wall(`${tag}${z} N`, [x1, 4], [x0, 4], z), wall(`${tag}${z} W`, [x0, 4], [x0, 0], z),
];

/**
 * A 4 m x 4 m house of two 2.5 m storeys, with a knee wall, door, window and roof above, on the ground floor `ground`.
 * `heightTyped`: F1's height typed (default). `extension`: a 4 m extension east on a slab, a storey on two floors.
 * `walls`: values the ground storey's walls are saved with. `secondZone`: the extension is a second zone over the same
 * ground floor type, so the storey is on one floor type in two zones.
 */
function open(ground: Record<string, unknown>, opts: { heightTyped?: boolean; extension?: boolean; walls?: Record<string, unknown>; secondZone?: boolean } = {}) {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.getState().addZone({ name: 'Dwelling', floorArea: 16, height: 5, volume: 80 });
  const zoneId = store.getState().zones[0]!.id;
  const ext = opts.extension || opts.secondZone ? [
    wall('X0 S', [4, 0], [8, 0], 0), wall('X0 E', [8, 0], [8, 4], 0), wall('X0 N', [8, 4], [4, 4], 0),
    { type: 'BuildingElementGround', name: 'Slab', floor_type: 'Slab_no_edge_insulation', area: 16, pitch: 180, parent_element: null, coordinates: square(0, 4, 8),
      ...(opts.secondZone ? ground : {}) },
  ] : [];
  store.getState().addElements([
    ...box(0, 0, 4, 'H').map((w) => ({ ...w, ...opts.walls })), ...box(1, 0, 4, 'H'),
    wall('Knee wall', [0, 1], [0, 3], 1, { height: 1.2, area: 2.4 }),
    wall('Door', [1, 4], [2, 4], 1, { is_external_door: true, height: 2.1, width: 1, area: 2.1 }),
    { type: 'BuildingElementTransparent', name: 'Window', height: 1.2, width: 1, area: 1.2, pitch: 90, base_height: 3.4,
      parent_element: 'H1 S', coordinates: [{ x: 1, y: 0, z: 1 }, { x: 2, y: 0, z: 1 }] },
    { type: 'BuildingElementOpaque', name: 'Roof', height: 4, width: 4, area: 16, pitch: 40, base_height: 5, parent_element: null, coordinates: square(1, 0, 4) },
    { type: 'BuildingElementGround', name: 'Floor', area: 16, pitch: 180, parent_element: null, coordinates: square(0, 0, 4), ...ground },
  ].map((e) => ({ ...e, zoneId })) as never);
  if (ext.length) {
    if (opts.secondZone) store.getState().addZone({ name: 'Extension', floorArea: 16, height: 2.5, volume: 40 });
    const extZone = store.getState().zones.at(-1)!.id;
    store.getState().addElements(ext.map((e) => ({ ...e, zoneId: extZone })) as never);
  }
  if (opts.heightTyped !== false) {
    const f1 = store.getState().floors.find((floor) => floor.zIndex === 0)!;
    store.getState().updateFloor(f1.id, { height: 2.5, heightUserOverride: true, floorZone: 0 });
  }
  store.setState({ defaultsLoading: false } as never);
  return store;
}

function select(store: Store, name: string) {
  const id = Object.values(store.getState().elementsById).find((e) => e.name === name)!.id;
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id } as never} setSelection={vi.fn()} useCard={false} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
}
const base = (store: Store, name: string) =>
  (Object.values(store.getState().elementsById).find((e) => e.name === name) as { base_height?: number }).base_height;

const ABOVE = ['H1 S', 'H1 E', 'H1 N', 'H1 W', 'Knee wall', 'Door', 'Window', 'Roof'];
/** The bases above the ground storey, moved by `by`. */
const above = (by: number) => Object.fromEntries(ABOVE.map((name, i) => [name, [2.5, 2.5, 2.5, 2.5, 2.5, 2.5, 3.4, 5][i]! + by]));
const bases = (store: Store, names: string[]) => Object.fromEntries(names.map((name) => [name, base(store, name)]));
const useButton = (words: string) => screen.getByRole('button', { name: new RegExp(`Base height: use ${words}`) });
const shownText = () => document.body.textContent ?? '';

const HEATED_BASEMENT = { floor_type: 'Heated_basement', depth_basement_floor: 1.9 };
const GROUND = ['H0 S', 'H0 E', 'H0 N', 'H0 W'];

/** Each warning in the model about a storey's base or the floor stack, as `element: message`. */
/** Every warning on every element, as `element: message`. */
function allMessages(store: Store): string[] {
  const { elementsById, floors } = store.getState();
  return Object.values(elementsById).flatMap((el) => validateElementCore(el, { floors, elementsById, schemaPort: canonicalGeometrySchemaPort }).warnings
    .map((w) => `${el.name}: ${w.message.replace(/^.*?\): /, '')}`));
}
function stackMessages(store: Store): string[] {
  const { elementsById, floors } = store.getState();
  return Object.values(elementsById).flatMap((el) => validateElementCore(el, { floors, elementsById, schemaPort: canonicalGeometrySchemaPort }).warnings
    .filter((w) => w.fix === 'storey_base' || w.fieldKey === FLOOR_STACK_WARNING_FIELD_KEY || /The base height is not|The walls start at|is below the floor of its storey/.test(w.message))
    .map((w) => `${el.name}: ${w.message.replace(/^.*?\): /, '')}`));
}
const named = (store: Store, name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
/** Every base, and each storey's base and height, as saved and opened again. */
function snapshot(store: Store) {
  const { elementsById, floors } = store.getState();
  return {
    bases: Object.fromEntries(Object.values(elementsById).map((el) => [el.name, (el as { base_height?: number }).base_height])),
    floors: floors.map((f) => ({ z: f.zIndex, base: f.baseHeight, height: f.height })),
  };
}
function reopen(store: Store) {
  const opened = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  const { notices } = opened.getState().loadFromCSV(asOlderWriter(store.getState().generateCSV({ allowUnresolvedMigration: true })));
  opened.setState({ defaultsLoading: false } as never);
  return { opened, notices };
}

describe('a storey whose walls all stand on its base, over a ground floor that gives one base', () => {
  const grounds = [
    { words: 'the basement floor', ground: HEATED_BASEMENT, base: -1.9, floorWords: 'this basement floor', wallWords: 'the basement floor surface' },
    { words: 'the unheated basement', ground: { floor_type: 'Unheated_basement', depth_basement_floor: 2, extra_json: { height_basement_walls: 0.5 } }, base: 0.5, floorWords: "the top of this basement's walls", wallWords: "the top of the unheated basement's walls" },
    { words: 'the suspended floor', ground: { floor_type: 'Suspended_floor', extra_json: { height_upper_surface: 0.15 } }, base: 0.15, floorWords: 'the top of this floor', wallWords: 'the top of the suspended floor' },
  ];
  for (const { words, ground, base: to, floorWords } of grounds) {
    for (const heightTyped of [true, false]) {
      for (const via of ['the wall\'s Use', 'the floor\'s Use'] as const) {
        it(`moves as a storey by ${via}: ${words}, F1 height ${heightTyped ? 'typed' : 'from its walls'}`, () => {
          const store = open(ground, { heightTyped });
          const before = snapshot(store);
          expect(stackMessages(store)).toEqual([`Floor: The walls start at 0 m, but ${floorWords} is at ${to} m. Set the base of F1 to ${to} m.`]);
          if (via === 'the wall\'s Use') {
            select(store, 'H0 S');
            fireEvent.click(useButton(words));
          } else {
            select(store, 'Floor');
            fireEvent.click(screen.getByRole('button', { name: new RegExp(`Use ${to} m`) }));
          }
          expect(store.getState().floors.find((floor) => floor.zIndex === 0)).toMatchObject({ baseHeight: to, baseHeightUserOverride: true });
          expect(bases(store, GROUND)).toEqual(Object.fromEntries(GROUND.map((n) => [n, to])));
          const moved = bases(store, ABOVE);
          for (const [name, want] of Object.entries(above(to))) expect(moved[name], name).toBeCloseTo(want, 9);
          expect(stackMessages(store)).toEqual([]);
          expect(shownText()).not.toMatch(/The base height is not|The walls start at/);
          // One step: Undo puts the storey and everything on it back.
          act(() => store.getState().undo());
          expect(snapshot(store)).toEqual(before);
        });
      }
    }
  }

  for (const { words, ground, base: to } of grounds) {
    for (const heightTyped of [true, false]) {
      it(`a storey on two floors: each wall's Use puts that wall on ${words} and keeps its top (F1 height ${heightTyped ? 'typed' : 'from its walls'})`, () => {
        const store = open(ground, { extension: true, heightTyped });
        const before = snapshot(store);
        const height = Math.round((2.5 - to) * 100) / 100;
        expect(stackMessages(store).filter((m) => m.startsWith('Floor:'))).toEqual([]);
        select(store, 'H0 S');
        fireEvent.click(useButton(words));
        expect(currentUndoToast()?.message).toBe(`Set the base of 'H0 S' to ${to} m and its height to ${height} m, so its top stays at 2.5 m.`);
        expect(store.getState().floors.find((floor) => floor.zIndex === 0)!.baseHeightUserOverride).not.toBe(true);
        expect(named(store, 'H0 S')).toMatchObject({ base_height: to, height, area: Math.round(4 * height * 100) / 100 });
        expect(bases(store, ['H0 N', 'X0 S'])).toEqual({ 'H0 N': 0, 'X0 S': 0 });
        // Nothing above moves: the wall's top is where it was, and its height is the storey's.
        expect(bases(store, ABOVE)).toEqual(above(0));
        expect(screen.queryByRole('button', { name: /Height: use storey height/i })).toBeNull();
        // One step: Undo puts the wall back.
        act(() => store.getState().undo());
        expect(snapshot(store)).toEqual(before);
        // Every wall over the ground floor, most of the storey by length: the storey keeps its height.
        for (const name of GROUND) {
          cleanup();
          select(store, name);
          fireEvent.click(screen.getByRole('button', { name: new RegExp(`Base height: use ${words}`) }));
        }
        for (const name of GROUND) expect(named(store, name), name).toMatchObject({ base_height: to, height });
        expect(bases(store, ['X0 S', 'X0 E', 'X0 N', ...ABOVE])).toEqual({ 'X0 S': 0, 'X0 E': 0, 'X0 N': 0, ...above(0) });
        expect(stackMessages(store)).toEqual([]);
        // A ceiling height typed for the storey moves each wall's top as it moves on a storey with no ground floor base.
        const typeCeiling = (s: Store) => act(() => s.getState().updateFloor(s.getState().floors.find((floor) => floor.zIndex === 0)!.id, { height: 2.7, heightUserOverride: true }));
        const plain = open(ground, { extension: true, heightTyped });
        typeCeiling(plain);
        typeCeiling(store);
        const top = (s: Store, name: string) => { const w = named(s, name) as { base_height: number; height: number }; return Math.round((w.base_height + w.height) * 100) / 100; };
        for (const name of [...GROUND, 'X0 S']) expect(top(store, name), name).toBe(top(plain, name));
        expect(bases(store, ABOVE)).toEqual(bases(plain, ABOVE));
        expect(stackMessages(store)).toEqual([]);
      });
    }
  }

  it('a wall on the storey above the basement floor takes no base from it', () => {
    const store = open(HEATED_BASEMENT);
    select(store, 'H1 S');
    expect(screen.queryByRole('button', { name: /Base height: use the basement floor/ })).toBeNull();
    expect(shownText()).not.toMatch(/basement floor surface/);
  });

  for (const { words, ground, base: to, wallWords } of grounds) {
    it(`a typed storey base is the assessor's: each wall names its own base and its Use sets that wall only, top kept (${words})`, () => {
      const store = open(ground);
      const f1 = store.getState().floors.find((floor) => floor.zIndex === 0)!;
      store.getState().updateFloor(f1.id, { baseHeight: 0, baseHeightUserOverride: true });
      expect(stackMessages(store)).toEqual(GROUND.map((n) => `${n}: The base height is not ${wallWords}, about ${to} m. Enter a base height of ${to} m and a height of ${Math.round((2.5 - to) * 100) / 100} m.`));
      select(store, 'H0 S');
      fireEvent.click(useButton(words));
      expect(store.getState().floors.find((floor) => floor.zIndex === 0)).toMatchObject({ baseHeight: 0, baseHeightUserOverride: true });
      expect(named(store, 'H0 S')).toMatchObject({ base_height: to, height: Math.round((2.5 - to) * 100) / 100 });
      expect(bases(store, ['H0 E', ...ABOVE])).toEqual({ 'H0 E': 0, ...above(0) });
      expect(stackMessages(store).filter((m) => m.startsWith('H0 S') || m.includes('top of this wall'))).toEqual([]);
    });
  }

  it('a bay part on the storey counts for nothing, and moves once with the storey', () => {
    const store = open(HEATED_BASEMENT);
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([wall('Bay front', [1, -1], [3, -1], 0, { zoneId, height: 2.5, base_height: 0,
      extra_json: { hemie_bundle: { kind: 'bay', bundle_id: 'bay-1', role: 'wall:front' } } })] as never);
    expect(stackMessages(store)).toEqual(['Floor: The walls start at 0 m, but this basement floor is at -1.9 m. Set the base of F1 to -1.9 m.']);
    select(store, 'Floor');
    fireEvent.click(screen.getByRole('button', { name: /Use -1\.9 m/ }));
    expect(bases(store, [...GROUND, 'Bay front'])).toEqual({ ...Object.fromEntries(GROUND.map((n) => [n, -1.9])), 'Bay front': -1.9 });
    expect(stackMessages(store)).toEqual([]);
  });

  for (const { words, ground } of grounds) {
    it(`a bay wall has no ground-floor Use over ${words}: its bundle owns its base`, () => {
      const store = open(ground);
      const zoneId = store.getState().zones[0]!.id;
      store.getState().addElements([wall('Bay front', [1, 0], [3, 0], 0, { zoneId, height: 2.5, base_height: 0,
        extra_json: { hemie_bundle: { kind: 'bay', bundle_id: 'bay-1', role: 'wall:front' } } })] as never);
      // Positive control: the sibling ground wall is offered the Use in the same model.
      select(store, 'H0 S');
      expect(useButton(words)).toBeTruthy();
      cleanup();
      select(store, 'Bay front');
      expect(screen.queryByRole('button', { name: /Base height: use/ })).toBeNull();
      expect(shownText()).not.toMatch(new RegExp(words));
    });

    it(`the wall above a conservatory has no Use over ${words}: it stands on the conservatory's roof`, () => {
      const store = open(ground);
      const host = Object.values(store.getState().elementsById).find((e) => e.name === 'H0 S') as BuildingElementOpaque;
      const footprint = [{ along: 1, out: 0 }, { along: 1, out: 2 }, { along: 3, out: 2 }, { along: 3, out: 0 }];
      expect(drawHemieBundle(store.getState(), 'conservatory', host, { footprint, conservatoryType: 'non-separated', wallHeight: 2.1, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5 })).not.toHaveProperty('problem');
      const over = Object.values(store.getState().elementsById).find((e) => getHostSplit(e)?.piece === 'strip')!;
      select(store, over.name);
      expect(screen.queryByRole('button', { name: /Base height: use/ })).toBeNull();
      expect(shownText()).not.toMatch(new RegExp(words));
    });
  }

  it('a storey of two zones over basement floors: one message, on one floor, and one move', () => {
    const store = open(HEATED_BASEMENT, { secondZone: true });
    expect(stackMessages(store)).toEqual(['Floor: The walls start at 0 m, but this basement floor is at -1.9 m. Set the base of F1 to -1.9 m.']);
    select(store, 'Floor');
    fireEvent.click(screen.getByRole('button', { name: /Use -1\.9 m/ }));
    const all = [...GROUND, 'X0 S', 'X0 E', 'X0 N'];
    expect(bases(store, all)).toEqual(Object.fromEntries(all.map((n) => [n, -1.9])));
    const moved = bases(store, ABOVE);
    for (const [name, want] of Object.entries(above(-1.9))) expect(moved[name], name).toBeCloseTo(want, 9);
    expect(stackMessages(store)).toEqual([]);
  });

  it('a storey below ground does not move as a storey', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    store.getState().addZone({ name: 'Dwelling', floorArea: 16, height: 5, volume: 80 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([
      ...box(-1, 0, 4, 'B').map((w) => ({ ...w, base_height: -2.5 })), ...box(0, 0, 4, 'H'),
      { type: 'BuildingElementGround', name: 'Floor', area: 16, pitch: 180, parent_element: null, coordinates: square(-1, 0, 4), ...HEATED_BASEMENT },
    ].map((e) => ({ ...e, zoneId })) as never);
    store.setState({ defaultsLoading: false } as never);
    const before = snapshot(store);
    expect(stackMessages(store).filter((m) => m.startsWith('Floor:'))).toEqual([]);
    select(store, 'B-1 S');
    const use = screen.queryByRole('button', { name: /Base height: use the basement floor/ });
    if (use) fireEvent.click(use);
    // The storey stays; the other walls below ground stay. (A wall standing on the wall set follows it, as on any storey.)
    const after = snapshot(store);
    expect(after.floors).toEqual(before.floors);
    expect(bases(store, ['B-1 E', 'B-1 N', 'B-1 W', 'H0 E', 'H0 N', 'H0 W'])).toEqual({ 'B-1 E': -2.5, 'B-1 N': -2.5, 'B-1 W': -2.5, 'H0 E': 0, 'H0 N': 0, 'H0 W': 0 });
  });
});

describe('the ground storey\'s height counts a wall at its top only where it stands on its ground floor', () => {
  const storeyHeight = (store: Store) => {
    const { floors, elementsById } = store.getState();
    return withEffectiveStoreyHeights(floors, Object.values(elementsById)).find((f) => f.zIndex === 0)!.height;
  };
  const useOn = (store: Store, names: string[]) => {
    for (const name of names) {
      cleanup();
      select(store, name);
      fireEvent.click(screen.getByRole('button', { name: /Base height: use the (basement|suspended) floor/ }));
    }
  };

  it('a part basement beside a part suspended floor, no wall on the storey base: the storey keeps its height', () => {
    const store = open(HEATED_BASEMENT, { extension: true });
    act(() => store.getState().updateElement(named(store, 'Slab').id, { floor_type: 'Suspended_floor', extra_json: { height_upper_surface: 0.15 } } as never));
    useOn(store, [...GROUND, 'X0 S', 'X0 E', 'X0 N']);
    for (const name of ['H0 S', 'H0 N', 'H0 W']) expect(named(store, name), name).toMatchObject({ base_height: -1.9, height: 4.4 });
    for (const name of ['X0 S', 'X0 E', 'X0 N']) expect(named(store, name), name).toMatchObject({ base_height: 0.15, height: 2.35 });
    expect(storeyHeight(store)).toBe(2.5);
    expect(bases(store, ABOVE)).toEqual(above(0));
    expect(stackMessages(store)).toEqual([]);
  });

  // Walls drawn off the storey base by hand, over a slab, count as drawn: a stepped site (2.8 m from -0.3) and a raised
  // slab (2.5 m from 0.3). With the tie by length the taller wins, as before.
  for (const { name, walls, height } of [
    { name: 'a stepped site', walls: { base_height: -0.3, height: 2.8, area: 11.2 }, height: 2.8 },
    { name: 'a raised slab', walls: { base_height: 0.3, height: 2.5 }, height: 2.5 },
  ]) {
    it(`${name} over a slab: its walls count as drawn`, () => {
      const store = open({ floor_type: 'Slab_no_edge_insulation' }, { heightTyped: false });
      for (const n of ['H0 S', 'H0 N']) act(() => store.getState().updateElement(named(store, n).id, walls as never));
      expect(storeyHeight(store)).toBe(height);
    });
  }

  it('a storey moved onto its basement floor goes back with its walls when its base is typed 0', () => {
    const store = open(HEATED_BASEMENT);
    const before = snapshot(store).bases;
    select(store, 'H0 S');
    fireEvent.click(useButton('the basement floor'));
    expect(bases(store, GROUND)).toEqual(Object.fromEntries(GROUND.map((n) => [n, -1.9])));
    const f1 = store.getState().floors.find((floor) => floor.zIndex === 0)!;
    act(() => store.getState().updateFloor(f1.id, { baseHeight: 0, baseHeightUserOverride: true }));
    const after = snapshot(store).bases;
    for (const [n, b] of Object.entries(before)) if (b !== undefined) expect(after[n], n).toBeCloseTo(b, 9);
  });
});

// The rule: a ground-storey wall on its own ground floor carries the storey above at its top, measured from the stack's
// storey base (typed, else the walls' agreed base, else 0). Every path that puts its foot there keeps its top.
describe('every way onto the ground floor keeps each wall\'s top, and the storey above stays', () => {
  const typedZero = (ground: Record<string, unknown>) => {
    const store = open(ground);
    const f1 = store.getState().floors.find((floor) => floor.zIndex === 0)!;
    act(() => store.getState().updateFloor(f1.id, { baseHeight: 0, baseHeightUserOverride: true }));
    return store;
  };
  const ground = (store: Store) => withEffectiveStoreyHeights(store.getState().floors, Object.values(store.getState().elementsById)).find((f) => f.zIndex === 0)!;

  it('a typed base of 0, then each wall\'s Use: every wall reaches the basement floor, the storey stays 2.5 m from 0', () => {
    const store = typedZero(HEATED_BASEMENT);
    for (const name of GROUND) {
      cleanup();
      select(store, name);
      fireEvent.click(screen.getByRole('button', { name: /Base height: use the basement floor/ }));
    }
    for (const name of GROUND) expect(named(store, name), name).toMatchObject({ base_height: -1.9, height: 4.4 });
    expect(ground(store)).toMatchObject({ height: 2.5 });
    expect(bases(store, ABOVE)).toEqual(above(0));
    expect(stackMessages(store)).toEqual([]);
  });

  it('Use on every wall, then a typed base of 0.3: each wall keeps its foot, the storey and everything above move 0.3 m', () => {
    const store = typedZero(HEATED_BASEMENT);
    for (const name of GROUND) {
      cleanup();
      select(store, name);
      fireEvent.click(screen.getByRole('button', { name: /Base height: use the basement floor/ }));
    }
    const f0 = store.getState().floors.find((floor) => floor.zIndex === 0)!;
    act(() => store.getState().updateFloor(f0.id, { baseHeight: 0.3, baseHeightUserOverride: true }));
    for (const name of GROUND) expect(named(store, name), name).toMatchObject({ base_height: -1.9, height: 4.7 });
    expect(ground(store)).toMatchObject({ height: 2.5 });
    expect(bases(store, ABOVE)).toEqual(Object.fromEntries(Object.entries(above(0.3)).map(([k, v]) => [k, Math.round(v * 100) / 100])));
    expect(stackMessages(store)).toEqual([]);
  });

  it('the warning\'s text, followed on three walls of four: the storey above stays', () => {
    const store = typedZero(HEATED_BASEMENT);
    for (const name of ['H0 S', 'H0 E', 'H0 N']) {
      const { elementsById, floors } = store.getState();
      const message = validateElementCore(named(store, name), { floors, elementsById, schemaPort: canonicalGeometrySchemaPort }).warnings
        .map((w) => w.message).find((m) => m.includes('basement floor surface'))!;
      const [, base, height] = /Enter a base height of (-?[\d.]+) m and a height of ([\d.]+) m\./.exec(message)!;
      act(() => store.getState().updateElement(named(store, name).id, { base_height: Number(base), height: Number(height) } as never));
    }
    for (const name of ['H0 S', 'H0 E', 'H0 N']) expect(named(store, name), name).toMatchObject({ base_height: -1.9, height: 4.4 });
    expect(ground(store)).toMatchObject({ height: 2.5 });
    expect(bases(store, ABOVE)).toEqual(above(0));
  });

  it('opens one basement depth, every wall on it at its old height, as an older Use left them: each wall takes the storey above\'s base as its top', () => {
    const store = open(HEATED_BASEMENT);
    const { elementsById } = store.getState();
    store.setState({ elementsById: { ...elementsById, ...Object.fromEntries(GROUND.map((n) => [named(store, n).id, { ...named(store, n), base_height: -1.9 }])) } } as never);
    const opened = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    const { notices } = opened.getState().loadFromCSV(withWriterRow(store.getState().generateCSV({ allowUnresolvedMigration: true }), 28));
    opened.setState({ defaultsLoading: false } as never);
    for (const name of GROUND) expect(named(opened, name), name).toMatchObject({ base_height: -1.9, height: 4.4 });
    expect(bases(opened, ABOVE)).toEqual(above(0));
    for (const name of GROUND) expect(notices.join('\n')).toContain(`${name} height changed from 2.5 to 4.4`);
    expect(allMessages(opened)).toEqual([]);
  });

  it('opens two basement depths, no wall on the storey base, as an older Use left them: each wall takes the storey above\'s base as its top', () => {
    const store = open(HEATED_BASEMENT, { extension: true });
    act(() => store.getState().updateElement(named(store, 'Slab').id, { floor_type: 'Heated_basement', depth_basement_floor: 2.4 } as never));
    // As writer 28's Use left them: each foot on its own ground floor, each height kept, the storey above where it was.
    const walls = Object.values(store.getState().elementsById).filter((el) => /^[HX]0 /.test(el.name));
    const footOf = (el: (typeof walls)[number]) => groundFloorBase(el, Object.values(store.getState().elementsById))!.base;
    store.setState({ elementsById: { ...store.getState().elementsById, ...Object.fromEntries(walls.map((el) => [el.id, { ...el, base_height: footOf(el) }])) } } as never);
    const opened = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    opened.getState().loadFromCSV(withWriterRow(store.getState().generateCSV({ allowUnresolvedMigration: true }), 28));
    for (const name of GROUND) {
      const foot = (named(opened, name) as { base_height: number }).base_height;
      expect([-1.9, -2.4]).toContain(foot);
      expect(named(opened, name), name).toMatchObject({ height: Math.round((2.5 - foot) * 100) / 100 });
    }
    expect(bases(opened, ABOVE)).toEqual(above(0));
  });
});

describe('the wall\'s Use on a shaped wall, and where it cannot keep the top', () => {
  it('a shaped top stays where it is: the face\'s top is the depth higher above the new base', () => {
    const store = open(HEATED_BASEMENT, { extension: true });
    const face = { kind: 'profiled-line-face', top_profile: [{ t: 0, h: 2.5 }, { t: 0.5, h: 3 }, { t: 1, h: 2.5 }], bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] };
    act(() => store.getState().updateElement(named(store, 'H0 S').id, { height: 2.75, area: 11, extra_json: { geometry_face: face } } as never));
    select(store, 'H0 S');
    fireEvent.click(useButton('the basement floor'));
    const wall = named(store, 'H0 S') as unknown as { base_height: number; height: number; area: number; extra_json: { geometry_face: typeof face } };
    expect(wall).toMatchObject({ base_height: -1.9, height: 4.65, area: 18.6 });
    expect(wall.extra_json.geometry_face.top_profile).toEqual([{ t: 0, h: 4.4 }, { t: 0.5, h: 4.9 }, { t: 1, h: 4.4 }]);
    expect(wall.extra_json.geometry_face.bottom_profile).toEqual(face.bottom_profile);
  });

  it('a shaped bottom edge: Use refuses and names the fix; with the bottom edge flat, Use takes the wall down', () => {
    const store = open(HEATED_BASEMENT, { extension: true });
    const face = { kind: 'profiled-line-face', top_profile: [{ t: 0, h: 2.5 }, { t: 1, h: 2.5 }], bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0.3 }] };
    act(() => store.getState().updateElement(named(store, 'H0 S').id, { height: 2.35, area: 9.4, extra_json: { geometry_face: face } } as never));
    const before = snapshot(store);
    select(store, 'H0 S');
    fireEvent.click(useButton('the basement floor'));
    expect(currentUndoToast()).toMatchObject({ error: true, message: "The bottom edge of 'H0 S' has a shape. Make its bottom edge flat in Shape first." });
    expect(snapshot(store)).toEqual(before);
    // The fix, as the Shape rows commit it: a flat bottom edge.
    const patch = wallShapePatch(named(store, 'H0 S'), wallShapeCommit({ top: face.top_profile, bottom: [{ t: 0, h: 0 }, { t: 1, h: 0 }] }, { top: 'flat', bottom: 'flat' }), 0)!;
    act(() => store.getState().updateElement(named(store, 'H0 S').id, patch as never));
    cleanup();
    select(store, 'H0 S');
    fireEvent.click(useButton('the basement floor'));
    expect(named(store, 'H0 S')).toMatchObject({ base_height: -1.9, height: 4.4 });
    expect(stackMessages(store).filter((m) => m.startsWith('H0 S'))).toEqual([]);
  });

  it('a wall whose top is below its ground floor: Use refuses and names the fix; the typed base and height clear the message', () => {
    const store = open({ floor_type: 'Suspended_floor', extra_json: { height_upper_surface: 0.15 } }, { extension: true });
    act(() => store.getState().updateElement(named(store, 'H0 S').id, { height: 0.1, area: 0.4 } as never));
    const before = snapshot(store);
    select(store, 'H0 S');
    fireEvent.click(useButton('the suspended floor'));
    expect(currentUndoToast()).toMatchObject({ error: true, message: "The top of 'H0 S', 0.1 m, is not above 0.15 m. Enter its base height and height." });
    expect(snapshot(store)).toEqual(before);
    expect(screen.getByLabelText('Base height')).toHaveProperty('value', '0');
    for (const [label, value] of [['Base height', '0.15'], ['Height', '2.35']] as const) {
      const input = screen.getByLabelText(label);
      fireEvent.change(input, { target: { value } });
      fireEvent.blur(input);
    }
    expect(named(store, 'H0 S')).toMatchObject({ base_height: 0.15, height: 2.35 });
    expect(stackMessages(store).filter((m) => m.startsWith('H0 S'))).toEqual([]);
  });

  it('a wall with no height has no top to keep: Use sets its base, in one step with its notice', () => {
    const store = open(HEATED_BASEMENT, { extension: true });
    act(() => store.getState().updateElement(named(store, 'H0 S').id, { height: undefined } as never));
    const before = snapshot(store);
    select(store, 'H0 S');
    fireEvent.click(useButton('the basement floor'));
    expect(currentUndoToast()?.message).toBe("Set the base of 'H0 S' to -1.9 m.");
    expect(named(store, 'H0 S')).toMatchObject({ base_height: -1.9 });
    act(() => store.getState().undo());
    expect(snapshot(store)).toEqual(before);
  });
});

describe('on HEM:EPC, a wall alone does not go onto a basement floor', () => {
  const EPC_REASON = "HEM:EPC takes a basement under part of a storey on the floor below. Draw the basement under part of F1 on F0: the basement walls and the basement floor 'Floor', under the rooms above the basement.";
  const epcPort = { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) };

  it('Use is off with the reason, and the basement floor alone names the same drawing, once', () => {
    const store = open(HEATED_BASEMENT, { extension: true });
    const before = snapshot(store);
    const id = named(store, 'H0 S').id;
    render(
      <GeometryEditorServicePortsProvider schemaPort={epcPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <ElementCreator selection={{ type: 'element', id } as never} setSelection={vi.fn()} useCard={false} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    const use = useButton('the basement floor');
    expect(use).toHaveAttribute('aria-disabled', 'true');
    expect(use).toHaveAccessibleDescription(EPC_REASON);
    fireEvent.click(use);
    expect(snapshot(store)).toEqual(before);
    const { elementsById, floors, complianceSettings } = store.getState();
    const messages = Object.values(elementsById).flatMap((el) => validateElementCore(el, { floors, elementsById, schemaPort: epcPort as never, complianceSettings }).warnings
      .map((w) => w.message).filter((m) => m.includes('basement floor')));
    expect(messages).toEqual([`Floor (BuildingElementGround): ${EPC_REASON}`]);
    // The drawing it names converts: `a_basement_drawn_on_f1_names_the_f0_drawing_that_converts` (hemie_parts.rs).
  });

  it('a base typed onto the basement floor: the basement floor\'s one message, none on the walls', () => {
    const store = open(HEATED_BASEMENT, { extension: true });
    act(() => store.getState().updateElement(named(store, 'H0 S').id, { base_height: -1.9 } as never));
    const { elementsById, floors, complianceSettings } = store.getState();
    const messages = Object.values(elementsById).flatMap((el) => validateElementCore(el, { floors, elementsById, schemaPort: epcPort as never, complianceSettings }).warnings
      .map((w) => `${el.name}: ${w.message.replace(/^.*?\): /, '')}`));
    expect(messages).toEqual([`Floor: ${EPC_REASON}`]);
  });

  it('a storey that moves as a whole keeps Use on', () => {
    const store = open(HEATED_BASEMENT);
    const id = named(store, 'H0 S').id;
    render(
      <GeometryEditorServicePortsProvider schemaPort={epcPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <ElementCreator selection={{ type: 'element', id } as never} setSelection={vi.fn()} useCard={false} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    expect(useButton('the basement floor')).not.toHaveAttribute('aria-disabled');
  });
});

describe('a storey the older Use left with one wall on the basement floor keeps each wall\'s own message and Use', () => {
  it('each other wall names its base; the wall\'s Use sets that wall only', () => {
    const store = open(HEATED_BASEMENT);
    store.getState().updateElement(named(store, 'H0 S').id, { base_height: -1.9 } as never);
    const wallMessage = 'The base height is not the basement floor surface, about -1.9 m. Enter a base height of -1.9 m and a height of 4.4 m.';
    // H0 S stands on its basement floor, off its storey's base: the floor-stack check leaves it to the ground check
    // (groundOwns), so it shows no message at all, not "The base of this wall is not the base of F1".
    expect(stackMessages(store).filter((m) => !/^(H1 |Knee wall|Door|Roof)/.test(m))).toEqual(
      ['H0 E', 'H0 N', 'H0 W'].map((n) => `${n}: ${wallMessage}`));
    select(store, 'H0 E');
    fireEvent.click(useButton('the basement floor'));
    expect(bases(store, ['H0 S', 'H0 E', 'H0 N', 'H1 S'])).toEqual({ 'H0 S': -1.9, 'H0 E': -1.9, 'H0 N': 0, 'H1 S': 2.5 });
    expect(named(store, 'H0 E')).toMatchObject({ height: 4.4 });
    expect(store.getState().floors.find((floor) => floor.zIndex === 0)!.baseHeightUserOverride).not.toBe(true);
  });
});

describe('a wall an older Use put on its ground floor at its old height opens with its storey\'s top', () => {
  for (const { words, ground, base: to } of [
    { words: 'basement floor', ground: HEATED_BASEMENT, base: -1.9 },
    { words: 'suspended floor', ground: { floor_type: 'Suspended_floor', extra_json: { height_upper_surface: 0.15 } }, base: 0.15 },
  ]) {
    it(`a part ${words}: the walls on it take the storey's top, with the open notice, once`, () => {
      const store = open(ground, { extension: true });
      // As writer 28's Use left them: the base on the ground floor, the height kept, the storey above where it was
      // (written straight to the state: today's edit would move the storey above with them).
      const { elementsById } = store.getState();
      store.setState({ elementsById: { ...elementsById, ...Object.fromEntries(['H0 S', 'H0 N'].map((n) => [named(store, n).id, { ...named(store, n), base_height: to }])) } } as never);
      expect(bases(store, ABOVE)).toEqual(above(0));
      const opened = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
      const { notices } = opened.getState().loadFromCSV(withWriterRow(store.getState().generateCSV({ allowUnresolvedMigration: true }), 28));
      opened.setState({ defaultsLoading: false } as never);
      const height = Math.round((2.5 - to) * 100) / 100;
      for (const n of ['H0 S', 'H0 N']) expect(named(opened, n), n).toMatchObject({ base_height: to, height, area: Math.round(4 * height * 100) / 100 });
      expect(named(opened, 'H0 E')).toMatchObject({ base_height: 0, height: 2.5 });
      expect(bases(opened, ABOVE)).toEqual(above(0));
      const text = notices.join('\n');
      for (const n of ['H0 S', 'H0 N']) {
        const line = `${n} height changed from 2.5 to ${height}, because it stands on the ${words} 'Floor', so open moved its top back to the storey above.`;
        expect(text.split(`${n} height`).length, n).toBe(2);
        expect(text).toContain(line);
      }
      expect(stackMessages(opened).filter((m) => /^H0 [SN]:/.test(m))).toEqual([]);
      const again = reopen(opened);
      expect(snapshot(again.opened)).toEqual(snapshot(opened));
      expect(again.notices.join('\n')).not.toMatch(/H0 [SN]/);
    });
  }
});

describe('open changes only the height an older Use kept', () => {
  const asWriter27 = (store: Store, walls: Record<string, Record<string, unknown>>) => {
    const { elementsById } = store.getState();
    store.setState({ elementsById: { ...elementsById, ...Object.fromEntries(Object.entries(walls).map(([n, v]) => [named(store, n).id, { ...named(store, n), ...v }])) } } as never);
    const opened = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    const { notices } = opened.getState().loadFromCSV(withWriterRow(store.getState().generateCSV({ allowUnresolvedMigration: true }), 28));
    opened.setState({ defaultsLoading: false } as never);
    return { opened, notices };
  };

  it('a wall on the basement floor with a height typed to 4.8 m keeps it', () => {
    const { opened, notices } = asWriter27(open(HEATED_BASEMENT, { extension: true }), { 'H0 S': { base_height: -1.9, height: 4.8, area: 19.2 } });
    expect(named(opened, 'H0 S')).toMatchObject({ base_height: -1.9, height: 4.8 });
    expect(notices.join('\n')).not.toContain('H0 S height');
  });

  it('a bungalow: a wall on the basement floor at its old height takes the top the other walls agree on', () => {
    const store = open(HEATED_BASEMENT, { extension: true });
    const kept = Object.fromEntries(Object.entries(store.getState().elementsById).filter(([, el]) => storeyOfPoints(el.coordinates) === 0));
    store.setState({ elementsById: kept, elementIds: Object.keys(kept) } as never);
    const { opened, notices } = asWriter27(store, { 'H0 S': { base_height: -1.9 } });
    expect(named(opened, 'H0 S')).toMatchObject({ base_height: -1.9, height: 4.4, area: 17.6 });
    expect(named(opened, 'X0 S')).toMatchObject({ base_height: 0, height: 2.5 });
    expect(notices.join('\n')).toContain('H0 S height changed from 2.5 to 4.4');
    expect(stackMessages(opened).filter((m) => m.startsWith('H0 S:'))).toEqual([]);
  });

  it('two storeys: a base typed onto the basement floor warns that the top is under F2; its fix keeps the storey above', () => {
    const store = open(HEATED_BASEMENT, { extension: true });
    act(() => store.getState().updateElement(named(store, 'H0 S').id, { base_height: -1.9 } as never));
    const warning = () => {
      const { elementsById, floors } = store.getState();
      return validateElementCore(named(store, 'H0 S'), { floors, elementsById, schemaPort: canonicalGeometrySchemaPort }).warnings
        .map((w) => w.message).find((m) => m.includes('The top of the wall'));
    };
    const message = warning()!;
    // One message for the gap, on H0 S: the walls above it keep their base. The other walls' own Use and the fixture's
    // roof keep theirs.
    const others = [
      ...['H0 E', 'H0 N', 'H0 W'].map((n) => `${n}: The base height is not the basement floor surface, about -1.9 m. Enter a base height of -1.9 m and a height of 4.4 m.`),
    ];
    expect(allMessages(store)).toEqual(['H0 S: The top of the wall is not at the base of F2. Enter a height of 4.4 m.', ...others]);
    const [, height] = /Enter a height of ([\d.]+) m\./.exec(message)!;
    act(() => store.getState().updateElement(named(store, 'H0 S').id, { height: Number(height) } as never));
    expect(named(store, 'H0 S')).toMatchObject({ base_height: -1.9, height: 4.4 });
    expect(warning()).toBeUndefined();
    expect(allMessages(store)).toEqual(others);
    expect(bases(store, ABOVE)).toEqual(above(0));
  });

  it('two storeys: a base typed onto the suspended floor at the storey\'s height runs into F2: one message, on that wall', () => {
    const store = open({ floor_type: 'Suspended_floor', extra_json: { height_upper_surface: 0.15 } }, { extension: true });
    act(() => store.getState().updateElement(named(store, 'H0 S').id, { base_height: 0.15 } as never));
    // H0 S's own message, not one on H1 S (the wall-below check gives way); the other walls' own Use and the roof.
    expect(allMessages(store)).toEqual([
      'H0 S: This wall runs into F2. Its 0.60 m² above that floor is not counted. Lower the wall to the floor of F2, or split the wall.',
      ...['H0 E', 'H0 N', 'H0 W'].map((n) => `${n}: The base height is not the top of the suspended floor, about 0.15 m. Enter a base height of 0.15 m and a height of 2.35 m.`),
    ]);
  });

  it('a typed base, then every wall on the basement floor at its old height: open and the live check agree, and a reopen shows nothing', () => {
    const store = open(HEATED_BASEMENT);
    const f0 = store.getState().floors.find((floor) => floor.zIndex === 0)!;
    act(() => store.getState().updateFloor(f0.id, { baseHeight: 0, baseHeightUserOverride: true }));
    const { elementsById } = store.getState();
    store.setState({ elementsById: { ...elementsById, ...Object.fromEntries(GROUND.map((n) => [named(store, n).id, { ...named(store, n), base_height: -1.9 }])) } } as never);
    // Live: each wall names the height that reaches F2, and nothing else names the gap.
    expect(allMessages(store)).toEqual([...GROUND.map((n) => `${n}: The top of the wall is not at the base of F2. Enter a height of 4.4 m.`)]);
    // Open, as writer 28 left it: each wall takes that same height.
    const opened = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    opened.getState().loadFromCSV(withWriterRow(store.getState().generateCSV({ allowUnresolvedMigration: true }), 28));
    opened.setState({ defaultsLoading: false } as never);
    for (const name of GROUND) expect(named(opened, name), name).toMatchObject({ base_height: -1.9, height: 4.4 });
    expect(bases(opened, ABOVE)).toEqual(above(0));
    expect(allMessages(opened)).toEqual([]);
    const again = reopen(opened);
    expect(snapshot(again.opened)).toEqual(snapshot(opened));
    expect(allMessages(again.opened)).toEqual([]);
  });

  it('three walls low on the basement floor and H0 W short at the storey base: the low tops first, then the storey gap', () => {
    const store = open(HEATED_BASEMENT, { extension: true });
    const low = ['H0 S', 'H0 E', 'H0 N'];
    // As a saved file holds it (an edit would move the walls standing on them).
    const set = (values: Record<string, Record<string, number>>) => store.setState({ elementsById: { ...store.getState().elementsById,
      ...Object.fromEntries(Object.entries(values).map(([n, v]) => [named(store, n).id, { ...named(store, n), ...v }])) } } as never);
    set({ ...Object.fromEntries(low.map((n) => [n, { base_height: -1.9 }])), 'H0 W': { height: 2.3, area: 9.2 } });
    // H0 W's gap to H1 W is its own fault, on H1 W; H0 W's base is its own Use; the low walls each name their height.
    const shortWall = [
      'H0 W: The base height is not the basement floor surface, about -1.9 m. Enter a base height of -1.9 m and a height of 4.2 m.',
      'H1 W: The top of the wall below is at 2.3 m. Set the base of this wall to 2.3 m.',
    ];
    expect(allMessages(store)).toEqual([...low.map((n) => `${n}: The top of the wall is not at the base of F2. Enter a height of 4.4 m.`), ...shortWall]);
    set(Object.fromEntries(low.map((n) => [n, { height: 4.4, area: 17.6 }])));
    // With the low tops fixed, the storey pair is judged again: the messages a slab gives for H0 W's short top.
    expect(allMessages(store)).toEqual([...shortWall,
      'Knee wall: The base of this wall does not meet the storey below. Change the base height of this wall to the top of the storey below.']);
  });

  it('a bungalow: a base typed onto the basement floor warns that the top is low; its fix reaches the other walls\' top', () => {
    const store = open(HEATED_BASEMENT, { extension: true });
    const kept = Object.fromEntries(Object.entries(store.getState().elementsById).filter(([, el]) => storeyOfPoints(el.coordinates) === 0));
    store.setState({ elementsById: kept, elementIds: Object.keys(kept) } as never);
    act(() => store.getState().updateElement(named(store, 'H0 S').id, { base_height: -1.9 } as never));
    const warning = () => {
      const { elementsById, floors } = store.getState();
      return validateElementCore(named(store, 'H0 S'), { floors, elementsById, schemaPort: canonicalGeometrySchemaPort }).warnings
        .map((w) => w.message).find((m) => m.includes('top of the other walls'));
    };
    const message = warning()!;
    expect(message).toContain('The top of the wall is not at the top of the other walls of its storey. Enter a height of 4.4 m.');
    const [, height] = /Enter a height of ([\d.]+) m\./.exec(message)!;
    act(() => store.getState().updateElement(named(store, 'H0 S').id, { height: Number(height) } as never));
    expect(named(store, 'H0 S')).toMatchObject({ base_height: -1.9, height: 4.4 });
    expect(warning()).toBeUndefined();
  });
});

/** A semi on a suspended floor at 0.15 m: its walls stand on it, 2.85 m high; `partyWall`: its west wall is a party wall with no base. F1's walls stand at 3 m. */
const semi = (partyWall: boolean) => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.getState().addZone({ name: 'Dwelling', floorArea: 32, height: 5, volume: 160 });
  const zoneId = store.getState().zones[0]!.id;
  const onFloor = { base_height: 0.15, height: 2.85 };
  const party = partyWall
    ? { type: 'BuildingElementPartyWall', name: 'P0 W', pitch: 90, height: 2.85, width: 4, area: 11.4, parent_element: null,
      coordinates: [{ x: 0, y: 4, z: 0 }, { x: 0, y: 0, z: 0 }] }
    : wall('P0 W', [0, 4], [0, 0], 0, onFloor);
  store.getState().addElements([
    ...box(0, 0, 4, 'H').slice(0, 3).map((w) => ({ ...w, ...onFloor })), party,
    ...box(1, 0, 4, 'H').map((w) => ({ ...w, base_height: 3 })),
    { type: 'BuildingElementAdjacentConditionedSpace', name: 'F1 floor', area: 16, pitch: 180, parent_element: null, coordinates: square(1, 0, 4) },
    { type: 'BuildingElementGround', name: 'Floor', floor_type: 'Suspended_floor', extra_json: { height_upper_surface: 0.15 }, area: 16, pitch: 180,
      parent_element: null, coordinates: square(0, 0, 4) },
  ].map((e) => ({ ...e, zoneId })) as never);
  store.setState({ defaultsLoading: false } as never);
  return store;
};

// The rule: one owner for the ground storey's wall base, and a wall with no base is no evidence of one.
describe('a party wall with no base does not set the ground storey\'s base', () => {
  const zone = (store: Store) => {
    const { zones, elementsById, floors } = store.getState();
    const { height, volume } = deriveZoneProperties(zones[0]!, Object.values(elementsById), floors);
    return { height, volume };
  };

  it('F1 stands at 3 m, F0 is 2.85 m high, no wall is below its storey, and the zone is as with a based wall', () => {
    const store = semi(true);
    const { floors, elementsById } = store.getState();
    const elements = Object.values(elementsById);
    const f0 = floors.find((f) => f.zIndex === 0)!;
    expect(getStrictStoreyHeight(f0, elements)).toBe(2.85);
    // The base offered to a wall drawn on an empty F1.
    const groundOnly = elements.filter((el) => storeyOfPoints(el.coordinates) === 0);
    expect(getCumulativeBaseHeightsByFloorId(floors, groundOnly).get(floors.find((f) => f.zIndex === 1)!.id)).toBe(3);
    expect(allMessages(store).filter((m) => /below the floor of its storey/.test(m))).toEqual([]);
    expect(zone(store)).toEqual(zone(semi(false)));
  });
});

describe('a whole model with walls on the ground floor shows no message and opens as saved', () => {
  const settle = (store: Store, set: (store: Store) => void) => {
    set(store);
    expect(stackMessages(store)).toEqual([]);
    const { opened, notices } = reopen(store);
    expect(snapshot(opened)).toEqual(snapshot(store));
    expect(notices.join('\n')).not.toMatch(/F1|F2|base/);
    expect(stackMessages(opened)).toEqual([]);
  };
  const setBase = (store: Store, name: string, value: number) => store.getState().updateElement(named(store, name).id, { base_height: value } as never);

  it('A: each wall set on the basement floor, and the storey above, knee wall, door and roof set by hand on their tops', () => {
    settle(open(HEATED_BASEMENT), (store) => {
      for (const n of GROUND) setBase(store, n, -1.9);
      const f2 = store.getState().floors.find((floor) => floor.zIndex === 1)!;
      store.getState().updateFloor(f2.id, { baseHeight: 0.6, baseHeightUserOverride: true });
      for (const [n, b] of Object.entries(above(-1.9))) setBase(store, n, b);
    });
  });

  it('B: each wall set on the basement floor, and the storey above given a base of 0.6 m', () => {
    settle(open(HEATED_BASEMENT), (store) => {
      for (const n of GROUND) setBase(store, n, -1.9);
      const f2 = store.getState().floors.find((floor) => floor.zIndex === 1)!;
      store.getState().updateFloor(f2.id, { baseHeight: 0.6, baseHeightUserOverride: true });
    });
  });

  it('G: a suspended floor, each wall on it but a party wall with no base', () => {
    settle(semi(true), () => {});
  });

  it('H: a house on a suspended floor at 0.15 m beside an extension on a slab raised to 0.3 m: F1 stands on the walls\' tops', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    store.getState().addZone({ name: 'Dwelling', floorArea: 32, height: 5, volume: 160 });
    const zoneId = store.getState().zones[0]!.id;
    const ground = (name: string, x0: number, x1: number, extra: Record<string, unknown>) =>
      ({ type: 'BuildingElementGround', name, area: 16, pitch: 180, parent_element: null, coordinates: square(0, x0, x1), ...extra });
    const raised = { base_height: 0.3, height: 2.7 };
    store.getState().addElements([
      ...box(0, 0, 4, 'H').filter((w) => w.name !== 'H0 E').map((w) => ({ ...w, base_height: 0.15, height: 2.85 })),
      wall('X0 S', [4, 0], [8, 0], 0, raised), wall('X0 E', [8, 0], [8, 4], 0, raised), wall('X0 N', [8, 4], [4, 4], 0, raised),
      ...box(1, 0, 4, 'H').map((w) => ({ ...w, base_height: 3 })),
      { type: 'BuildingElementAdjacentConditionedSpace', name: 'F1 floor', area: 16, pitch: 180, parent_element: null, coordinates: square(1, 0, 4) },
      ground('Floor', 0, 4, { floor_type: 'Suspended_floor', extra_json: { height_upper_surface: 0.15 } }),
      ground('Slab', 4, 8, { floor_type: 'Slab_no_edge_insulation' }),
    ].map((e) => ({ ...e, zoneId })) as never);
    store.setState({ defaultsLoading: false } as never);
    const { floors, elementsById } = store.getState();
    const groundOnly = Object.values(elementsById).filter((el) => storeyOfPoints(el.coordinates) === 0);
    // Every F0 wall's top is at 3 m: the base offered on an empty F1.
    expect(getCumulativeBaseHeightsByFloorId(floors, groundOnly).get(floors.find((f) => f.zIndex === 1)!.id)).toBe(3);
    settle(store, () => {});
  });

  it('F: a suspended floor, each wall at 0.3 m and 2.2 m high, so its top meets the storey above', () => {
    for (const heightTyped of [true, false]) {
      settle(open({ floor_type: 'Suspended_floor', extra_json: { height_upper_surface: 0.3 } }, { heightTyped, walls: { base_height: 0.3, height: 2.2 } }), () => {});
    }
  });
});

describe('the base a wall takes from the floor', () => {
  // 0 is a base, as any other: a party wall on the lowest storey reads as one on the storey above does.
  it('shows 0 on the ground storey and the storey base above it, for a wall that states none', () => {
    const store = open({ floor_type: 'Slab_no_edge_insulation' });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([0, 1].map((z) => ({
      type: 'BuildingElementPartyWall', name: `Party ${z}`, zoneId, pitch: 90, height: 2.5, width: 4, area: 10, coordinates: [{ x: 9, y: 0, z }, { x: 9, y: 4, z }],
    })) as never);
    for (const [name, shown] of [['Party 0', '0'], ['Party 1', '2.5']] as const) {
      select(store, name);
      const field = screen.getByLabelText(/^Base height/) as HTMLInputElement;
      expect([field.value, field.placeholder]).toEqual(['', shown]);
      expect(shownText()).toContain('from the floor');
      cleanup();
    }
  });
});

it('the base height says what uses it: a floor takes no opening, a wall does', () => {
  const store = open({ floor_type: 'Slab_no_edge_insulation' });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements([
    { type: 'BuildingElementAdjacentUnconditionedSpace_Simple', name: 'Unheated floor', zoneId, pitch: 180, area: 16, coordinates: square(1, 10, 14) },
    { type: 'BuildingElementAdjacentUnconditionedSpace_Simple', name: 'Unheated wall', zoneId, pitch: 90, height: 2.5, width: 4, area: 10, coordinates: [{ x: 9, y: 0, z: 0 }, { x: 9, y: 4, z: 0 }] },
  ] as never);
  for (const [name, use] of [['Unheated floor', 'Used for the 3D view only'], ['Unheated wall', 'The 3D view and new openings use it']] as const) {
    select(store, name);
    expect(shownText()).toContain(use);
    cleanup();
  }
});
