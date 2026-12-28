// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A window or door moved to another wall or roof: its place, its form and its host agree after the
// move, or it says why it cannot go there and nothing changes.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { OPEN_FIXES, withWriterRow } from '../../geometry/io/openFixes';
import { createGeometryStore, type GeometryStoreApi } from '../../stores/geometryStore';
import { withEffectiveStoreyHeights } from '../zoneDerivation';
import { proposeFacadeOpeningThermalBridges } from '../../geometry/thermalBridge/proposeFacadeOpenings';
import { proposeRoofOpeningThermalBridges } from '../../geometry/thermalBridge/proposeRoofOpenings';
import { ventInWindow } from '../../geometry/validation/partF/placement';
import { psiTable37ForCode } from '../simplifiedFabricMap';
import { moveOpeningToHost } from '../openingMove';
import { buildHostedLinearParentPatch, hostFacing, heightOnWall } from '../parentOrientation';
import { deriveFromHostRoof, findHostRoofId, isOpeningWithinWallLine, isPanelFullyOnRoof } from '../pvHostDerivation';
import { currentUndoToast, dismissUndoToast } from '../undoToast';

afterEach(dismissUndoToast);

type Pt = [number, number];
const turned = (deg: number) => ([x, y]: Pt): Pt => {
  const a = (deg * Math.PI) / 180;
  return [Math.round((x * Math.cos(a) - y * Math.sin(a)) * 1000) / 1000, Math.round((x * Math.sin(a) + y * Math.cos(a)) * 1000) / 1000];
};

/**
 * An 8 × 6 m house with 2.4 m walls and a 45° gable roof, its ridge along x at y = 3. The west gable is a wall
 * on the storey above, 3 m high at its middle. A flat roof and a hip end (a triangle) stand clear of the house.
 */
function house(bearing = 0) {
  const at = turned(bearing);
  const pts = (ring: Pt[], z: number) => ring.map((p) => { const [x, y] = at(p); return { x, y, z }; });
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Zone 1', floorArea: 48, height: 2.4, volume: 115 });
  const zoneId = store.getState().zones[0]!.id;
  const fabric = (name: string, ring: Pt[], z: number, over: Record<string, unknown>) => ({
    name, type: 'BuildingElementOpaque', zoneId, parent_element: null, coordinates: pts(ring, z), ...over,
  });
  const gable = { kind: 'profiled-line-face', top_profile: [{ t: 0, h: 0 }, { t: 0.5, h: 3 }, { t: 1, h: 0 }], bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] };
  store.getState().addElements([
    fabric('Front', [[0, 0], [8, 0]], 0, { width: 8, height: 2.4, base_height: 0, pitch: 90 }),
    fabric('Rear', [[8, 6], [0, 6]], 0, { width: 8, height: 2.4, base_height: 0, pitch: 90 }),
    fabric('Short', [[8, 0], [8, 0.7]], 0, { width: 0.7, height: 2.4, base_height: 0, pitch: 90 }),
    fabric('Low', [[8, 0.7], [8, 6]], 0, { width: 5.3, height: 0.8, base_height: 0, pitch: 90 }),
    fabric('Upper', [[0, 0], [8, 0]], 1, { width: 8, height: 2.4, base_height: 2.4, pitch: 90 }),
    fabric('Gable', [[0, 6], [0, 0]], 1, { width: 6, height: 1.5, base_height: 2.4, pitch: 90, extra_json: { geometry_face: gable } }),
    fabric('South slope', [[0, 0], [8, 0], [8, 3], [0, 3]], 1, { pitch: 45, base_height: 2.4 }),
    fabric('North slope', [[8, 6], [0, 6], [0, 3], [8, 3]], 1, { pitch: 45, base_height: 2.4 }),
    fabric('Flat roof', [[20, 0], [24, 0], [24, 4], [20, 4]], 1, { pitch: 0, base_height: 2.4 }),
    fabric('Hip end', [[30, 0], [36, 0], [33, 3]], 1, { pitch: 45, base_height: 2.4 }),
    fabric('Tiny slope', [[40, 0], [41, 0], [41, 0.5], [40, 0.5]], 1, { pitch: 45, base_height: 2.4 }),
  ] as never);
  const named = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
  const [a, b] = pts([[1, 0], [1.9, 0]], 0);
  store.getState().addElements([{
    name: 'Window', type: 'BuildingElementTransparent', zoneId, parent_element: 'Front', coordinates: [a, b],
    width: 0.9, height: 1.1, area: 0.99, pitch: 90, base_height: 0.9, frame_area_fraction: 0.25, free_area_height: 1.1, mid_height: 1.45, max_window_open_area: 0.5,
  }] as never);
  return { store, named };
}

const move = (store: GeometryStoreApi, opening: Element, host: Element) => moveOpeningToHost(store, opening.id, host);

/** What the drawing, the form and the save each read of the window agree with its host. */
function agrees({ store, named }: ReturnType<typeof house>, name: string, hostName: string) {
  const state = store.getState();
  const [opening, host] = [named(name), named(hostName)] as [Element & { width: number; height: number; area: number; base_height: number; mid_height?: number }, Element & { pitch: number; orientation360: number; base_height: number }];
  expect(opening.parent_element).toBe(hostName);
  expect(opening.coordinates.every((p) => p.z === host.coordinates[0]!.z)).toBe(true);
  const facing = hostFacing(opening, state.elementsById, state.globalOrientationOffset);
  if (host.coordinates.length === 2) {
    expect(opening.coordinates).toHaveLength(2);
    expect(isOpeningWithinWallLine(opening, host)).toBe(true);
    expect(facing.pitch).toBe(90);
  } else {
    expect(opening.coordinates.length).toBeGreaterThanOrEqual(3);
    expect(isPanelFullyOnRoof(opening as never, [host as never])).toBe(true);
    expect(findHostRoofId(opening as never, state.elementsById)).toBe(host.id);
    expect(facing.pitch).toBe(host.pitch);
    if (host.pitch > 0) expect(facing.orientation360).toBeCloseTo(host.orientation360, 1);
    // Its foot is on the roof: above the eaves by as much as it is in from them (45°).
    if (host.pitch === 0) expect(opening.base_height).toBeCloseTo(host.base_height, 2);
  }
  expect(state.validateElement(opening).issues.filter((i) => /not on|wall or roof|not inside|overlaps/.test(i.message))).toEqual([]);
  return opening;
}

function duplicate({ store, named }: ReturnType<typeof house>): Element {
  const before = store.getState().elementsById;
  store.getState().duplicateElements([named('Window').id]);
  return Object.values(store.getState().elementsById).find((e) => !before[e.id])!;
}

const SIZE = { width: 0.9, height: 1.1 };

describe('moving a window to another wall or roof', () => {
  it.each([0, 33])('from a wall to a slope: a shape in the roof, its own size, at the middle of the slope (plan turned %i°)', (bearing) => {
    const home = house(bearing);
    expect(move(home.store, home.named('Window'), home.named('South slope'))).toBeNull();
    const window = agrees(home, 'Window', 'South slope');
    expect(window.width).toBeCloseTo(SIZE.width, 2);
    expect(window.height).toBeCloseTo(SIZE.height, 2);
    expect(window.area).toBeCloseTo(0.99, 2);
    // Plan depth 1.1 × cos 45° = 0.778 m, centred on the slope's 3 m: its foot is 1.111 m in, so 2.4 + 1.111 = 3.51 m up.
    expect(window.base_height).toBeCloseTo(3.51, 2);
    // The middle of the window is half of 1.1 × sin 45° = 0.389 m above its foot.
    expect(window.mid_height).toBeCloseTo(3.9, 2);
  });

  it('from a gable to a slope, as the tester did with a duplicate', () => {
    const home = house();
    expect(move(home.store, home.named('Window'), home.named('Gable'))).toBeNull();
    const copy = duplicate(home);
    expect(move(home.store, copy, home.named('North slope'))).toBeNull();
    agrees(home, copy.name, 'North slope');
    agrees(home, 'Window', 'Gable');
  });

  it('two windows moved to one slope stand side by side', () => {
    const home = house();
    const copy = duplicate(home);
    move(home.store, home.named('Window'), home.named('South slope'));
    move(home.store, copy, home.named('South slope'));
    const [a, b] = [agrees(home, 'Window', 'South slope'), agrees(home, copy.name, 'South slope')];
    const span = (e: Element, k: 'x' | 'y') => [Math.min(...e.coordinates.map((p) => p[k])), Math.max(...e.coordinates.map((p) => p[k]))] as const;
    const clear = (['x', 'y'] as const).some((k) => span(a, k)[1] <= span(b, k)[0] + 0.02 || span(b, k)[1] <= span(a, k)[0] + 0.02);
    expect(clear).toBe(true);
  });

  it('from slope to slope, to a flat roof, to a hip end, and back to a wall, keeping its size', () => {
    const home = house(12);
    for (const host of ['South slope', 'North slope', 'Flat roof', 'Hip end', 'Rear', 'North slope', 'Gable', 'Upper']) {
      expect(move(home.store, home.named('Window'), home.named(host))).toBeNull();
      const window = agrees(home, 'Window', host);
      // A flat shape's width and height are the store's equal square (√0.99); its drawn corners hold 0.9 × 1.1.
      if (host !== 'Flat roof') expect([window.width, window.height], host).toEqual([expect.closeTo(0.9, 1), expect.closeTo(1.1, 1)]);
      expect(window.area).toBeCloseTo(0.99, 1);
    }
  });

  it('from wall to wall keeps its sill, on the storey above too', () => {
    const home = house();
    for (const host of ['Rear', 'Upper']) {
      expect(move(home.store, home.named('Window'), home.named(host))).toBeNull();
      agrees(home, 'Window', host);
      expect(heightOnWall(home.named('Window'), home.store.getState())).toBeCloseTo(0.9, 2);
      expect(currentUndoToast()).toBeNull();
    }
    expect(home.named('Window')).toMatchObject({ base_height: 3.3 });
  });

  it('to a gable it fits only at a lower sill: it goes there, and the undo notice says so', () => {
    const home = house();
    home.store.getState().updateElement(home.named('Window').id, { base_height: 1.3 } as never);
    home.store.getState().saveToHistory('sill');
    expect(move(home.store, home.named('Window'), home.named('Gable'))).toBeNull();
    const window = agrees(home, 'Window', 'Gable');
    // At the middle the gable is 3 − 0.45 = 2.55 m high at the window's sides, so a 1.1 m window has its sill at 1.45 m or less: 1.3 m fits.
    expect(heightOnWall(window, home.store.getState())).toBeCloseTo(1.3, 2);
    home.store.getState().updateElement(window.id, { base_height: 2.4 } as never);
    move(home.store, window, home.named('Rear'));
    home.store.getState().updateElement(window.id, { base_height: 1.9 } as never);
    expect(move(home.store, home.named('Window'), home.named('Gable'))).toBeNull();
    const sill = heightOnWall(agrees(home, 'Window', 'Gable'), home.store.getState())!;
    expect(sill).toBeLessThanOrEqual(1.46);
    expect(sill).toBeGreaterThan(1.3);
    expect(currentUndoToast()?.message).toBe(`Sill of 'Window' changed from 1.9 m to ${sill} m to fit 'Gable'.`);
  });

  it.each(['Short', 'Low', 'Tiny slope'])('to %s, too small for it: it says so and changes nothing', (host) => {
    const home = house();
    const before = home.store.getState().elementsById;
    expect(move(home.store, home.named('Window'), home.named(host)))
      .toBe(`'${host}' has no clear space for 'Window' (0.9 m × 1.1 m). Make 'Window' smaller, or choose another wall or roof.`);
    expect(home.store.getState().elementsById).toBe(before);
  });

  it('is one step to undo', () => {
    const home = house();
    home.store.getState().saveToHistory('start');
    const before = home.named('Window');
    move(home.store, before, home.named('South slope'));
    home.store.getState().saveToHistory('move');
    home.store.getState().undo();
    expect(home.named('Window')).toMatchObject({ parent_element: 'Front', coordinates: before.coordinates, base_height: 0.9 });
  });

  it('is saved and opened again as it stands, with no notice', () => {
    const home = house(12);
    move(home.store, home.named('Window'), home.named('South slope'));
    const csv = home.store.getState().generateCSV();
    const again = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = again.getState().loadFromCSV(csv);
    expect(notices.join('\n')).not.toContain('Window');
    const [a, b] = [home.named('Window'), Object.values(again.getState().elementsById).find((e) => e.name === 'Window')!] as unknown as Record<string, unknown>[];
    for (const key of ['parent_element', 'pitch', 'orientation360', 'base_height', 'mid_height', 'width', 'height', 'area']) expect(b![key], key).toEqual(a![key]);
  });

  it('a door goes to another wall, and says when the wall is too low for it', () => {
    const home = house();
    home.store.getState().addElements([{ name: 'Door', type: 'BuildingElementOpaque', is_external_door: true, zoneId: home.named('Front').zoneId, parent_element: 'Front',
      coordinates: [{ x: 4, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }], width: 1, height: 2, area: 2, pitch: 90, base_height: 0 }] as never);
    expect(move(home.store, home.named('Door'), home.named('Low'))).toBe("'Low' has no clear space for 'Door' (1 m × 2 m). Make 'Door' smaller, or choose another wall.");
    expect(move(home.store, home.named('Door'), home.named('Rear'))).toBeNull();
    agrees(home, 'Door', 'Rear');
  });

  it.each([0, 33])('to a wall another window or a door is in: it stands beside them, and past the last place it says so (plan turned %i°)', (bearing) => {
    const home = house(bearing);
    // Window is 1 to 1.9 m along Front; its copies start in the same place and go to Rear one by one, over a door.
    const at = turned(bearing);
    const [a, b] = [at([7, 6]), at([6, 6])];
    home.store.getState().addElements([{ name: 'Door', type: 'BuildingElementOpaque', is_external_door: true, zoneId: home.named('Rear').zoneId, parent_element: 'Rear',
      coordinates: [a, b].map(([x, y]) => ({ x, y, z: 0 })), width: 1, height: 2.1, area: 2.1, pitch: 90, base_height: 0 }] as never);
    const moved: string[] = [];
    let refusal: string | null = null;
    while (refusal === null && moved.length < 20) {
      const copy = duplicate(home);
      refusal = move(home.store, copy, home.named('Rear'));
      if (refusal === null) moved.push(copy.name);
    }
    // 8 m less the 1 m door leaves 6 m on one side and 1 m on the other: at least 5 windows of 0.9 m, each clear of all the rest.
    expect(moved.length).toBeGreaterThanOrEqual(5);
    for (const name of moved) agrees(home, name, 'Rear');
    expect(refusal).toMatch(/^'Rear' has no clear space for /);
    const door = home.named('Door');
    expect(home.store.getState().validateElement(door).issues.filter((i) => /overlaps/.test(i.message))).toEqual([]);
  });

  it('to a wall with one gap as wide as the window: it takes the gap', () => {
    const home = house();
    const add = (name: string, from: number, to: number) => home.store.getState().addElements([{ ...home.named('Window'), id: undefined, name, parent_element: 'Rear',
      coordinates: [{ x: 8 - from, y: 6, z: 0 }, { x: 8 - to, y: 6, z: 0 }], width: to - from, height: 2.4, base_height: 0 }] as never);
    add('A', 0, 2.03);
    add('B', 2.93, 8);
    expect(move(home.store, home.named('Window'), home.named('Rear'))).toBeNull();
    expect(agrees(home, 'Window', 'Rear').coordinates.map((p) => 8 - p.x)).toEqual([expect.closeTo(2.03, 2), expect.closeTo(2.93, 2)]);
  });

  it('to a slope with a dormer: it lies clear of the dormer', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/roofs/bungalow_loft_dormer.csv'), 'utf8'));
    const named = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
    expect(move(store, named('Window'), named('Roof 1 Wall (S) slope'))).toBeNull();
    const { coordinates } = named('Window');
    expect(coordinates).toHaveLength(4);
    // The dormer stands on x −1 to 1, y −3.5 to −1.861.
    const [xs, ys] = [coordinates.map((p) => p.x), coordinates.map((p) => p.y)];
    expect(Math.min(...xs) >= 0.989 || Math.max(...xs) <= -0.989 || Math.min(...ys) >= -1.872 || Math.max(...ys) <= -3.489).toBe(true);
  });

  it('to a slope with a solar panel, a rooflight drawn as a line and another window: it lies clear of them', () => {
    const home = house();
    const { zoneId } = home.named('Front');
    // The middle of the slope (4, 1.5) is under the panel; the line rooflight is 0.9 m wide and 1.1 × cos 45° = 0.778 m deep, up from y = 1.
    home.store.getState().addElements([
      { name: 'PV', type: 'OnSiteGeneration', zoneId, coordinates: [[3, 0.5], [5, 0.5], [5, 2.5], [3, 2.5]].map(([x, y]) => ({ x, y, z: 1 })), pitch: 45, base_height: 2.9, width: 2, height: 2.83 },
      { ...home.named('Window'), id: undefined, name: 'Line rooflight', parent_element: 'South slope', pitch: 45, base_height: 3.4, coordinates: [{ x: 5.1, y: 1, z: 1 }, { x: 6, y: 1, z: 1 }] },
    ] as never);
    const boxes = [[3, 5, 0.5, 2.5], [5.1, 6, 1, 1.778]];
    for (let n = 0; n < 4; n += 1) {
      const copy = duplicate(home);
      expect(move(home.store, copy, home.named('South slope'))).toBeNull();
      const { coordinates } = agrees(home, copy.name, 'South slope');
      const box = [Math.min(...coordinates.map((p) => p.x)), Math.max(...coordinates.map((p) => p.x)), Math.min(...coordinates.map((p) => p.y)), Math.max(...coordinates.map((p) => p.y))];
      for (const [x0, x1, y0, y1] of boxes) {
        expect(box[0]! >= x1! - 0.011 || box[1]! <= x0! + 0.011 || box[2]! >= y1! - 0.011 || box[3]! <= y0! + 0.011, `${JSON.stringify(box)} over ${JSON.stringify([x0, x1, y0, y1])}`).toBe(true);
      }
      boxes.push(box);
    }
  });
});

/** What the earlier editor's On row did: the host's name, pitch and facing, and the line where it was. */
function leftByEarlierEditor({ store, named }: ReturnType<typeof house>, name: string, roof: string) {
  store.getState().updateElement(named(name).id, buildHostedLinearParentPatch(named(name), named(roof), roof, null));
  expect(named(name)).toMatchObject({ parent_element: roof });
  expect(named(name).coordinates).toHaveLength(2);
}

const asEarlier = (csv: string) => withWriterRow(csv, OPEN_FIXES.windowsLeftOffRoofOnOpen.fixedInWriter - 1);

function open(text: string) {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const { notices } = store.getState().loadFromCSV(text);
  return { home: { store, named: (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)! }, notices: notices.join('\n') };
}

describe('opening a model an earlier editor saved with a window moved to a roof', () => {
  it.each(['Front', 'Gable'])('from %s: draws the window in the roof, at the roof\'s height, and says so once', (wall) => {
    const home = house();
    if (wall !== 'Front') expect(move(home.store, home.named('Window'), home.named(wall))).toBeNull();
    // As the earlier editor left it: the roof's name, the line still on the wall.
    const id = home.named('Window').id;
    home.store.getState().updateElement(id, { extra_json: { window_part_list: [{ mid_height_air_flow_path: (home.named('Window') as { mid_height?: number }).mid_height }] } } as never);
    leftByEarlierEditor(home, 'Window', 'South slope');
    const csv = home.store.getState().generateCSV();
    const old = open(asEarlier(csv));
    const window = agrees(old.home, 'Window', 'South slope');
    expect(window).toMatchObject({ pitch: 45, width: 0.9, height: 1.1 });
    // The same place and height as the move gives (3.51 m, and 3.90 m at its middle).
    expect([window.base_height, window.mid_height]).toEqual([expect.closeTo(3.51, 2), expect.closeTo(3.9, 2)]);
    expect((window.extra_json as { window_part_list: { mid_height_air_flow_path: number }[] }).window_part_list[0]!.mid_height_air_flow_path).toBeCloseTo(3.9, 2);
    expect(old.notices.match(/Window is now drawn in roof 'South slope'/g)).toHaveLength(1);
    // Saved now, it opens as it stands.
    expect(open(old.home.store.getState().generateCSV()).notices).not.toContain('Window is now');
  });

  // A window that no move left behind stays as saved, to the bit, and nothing says that it moved.
  const staysAsSaved = (home: ReturnType<typeof house>, names: string[], what: string) => {
    const csv = home.store.getState().generateCSV();
    const [old, now] = [open(asEarlier(csv)), open(csv)];
    expect(old.notices, what).not.toContain('is now drawn in roof');
    for (const name of names) {
      const plain = (e: Element) => ({ ...e, id: '', zoneId: '', floorId: '' });
      expect(plain(old.home.named(name)), `${what}: ${name}`).toEqual(plain(now.home.named(name)));
      expect(old.home.named(name).coordinates.map((p) => [p.x, p.y]), `${what}: ${name}`).toEqual(home.named(name).coordinates.map((p) => [expect.closeTo(p.x, 2), expect.closeTo(p.y, 2)]));
    }
  };

  const ROOFS: Record<string, Pt> = { 'Flat roof': [22, 2], 'South slope': [4, 1.5], 'North slope': [3, 4.5], 'Hip end': [33, 1], Mono: [52, 2] };
  it.each([0, 33])('leaves a rooflight drawn as a line on any roof, at every angle, on the roof or at a sill the assessor typed (plan turned %i°)', (bearing) => {
    const home = house(bearing);
    const at = turned(bearing);
    const { zoneId } = home.named('Front');
    // A lean-to that is no part of the house: a mono slope alone.
    home.store.getState().addElements([{ name: 'Mono', type: 'BuildingElementOpaque', zoneId, parent_element: null, pitch: 15, base_height: 2.1,
      coordinates: ([[50, 0], [54, 0], [54, 4], [50, 4]] as Pt[]).map((p) => { const [x, y] = at(p); return { x, y, z: 0 }; }) }] as never);
    const names: string[] = [];
    for (const [roof, [x, y]] of Object.entries(ROOFS)) {
      for (let angle = 0; angle < 180; angle += 15) {
        for (const sill of [undefined, 0.9]) {
          const by = (0.9 / 2) * Math.cos((angle * Math.PI) / 180), up = (0.9 / 2) * Math.sin((angle * Math.PI) / 180);
          const coordinates = ([[x - by, y - up], [x + by, y + up]] as Pt[]).map((p) => { const [px, py] = at(p); return { x: px, y: py, z: home.named(roof).coordinates[0]!.z }; });
          const { elementsById, floors, globalOrientationOffset } = home.store.getState();
          const foot = deriveFromHostRoof({ coordinates }, home.named(roof) as never, elementsById, withEffectiveStoreyHeights(floors, Object.values(elementsById)), globalOrientationOffset).base_height;
          const name = `${roof} ${angle} ${sill ?? 'on the roof'}`;
          names.push(name);
          home.store.getState().addElements([{ ...home.named('Window'), id: undefined, name, parent_element: roof, pitch: (home.named(roof) as { pitch?: number }).pitch, coordinates, base_height: sill ?? foot }] as never);
        }
      }
    }
    staysAsSaved(home, names, 'line rooflights');
  });

  it('leaves a line rooflight along the house wall that an extension\'s roof meets, on the roof', () => {
    const home = house();
    const { zoneId } = home.named('Front');
    // The flat roof and the lean-to both meet the wall 'Upper' (its foot at 2.4 m, its line y = 0): the rooflight's line is on the wall's line.
    home.store.getState().addElements([
      { name: 'Extension roof', type: 'BuildingElementOpaque', zoneId, parent_element: null, pitch: 0, base_height: 2.4, coordinates: [[0, -3], [4, -3], [4, 0], [0, 0]].map(([x, y]) => ({ x, y, z: 1 })) },
      // It rises 3 m × tan 10° = 0.53 m to the wall.
      { name: 'Lean-to', type: 'BuildingElementOpaque', zoneId, parent_element: null, pitch: 10, base_height: 2.4, coordinates: [[4, -3], [8, -3], [8, 0], [4, 0]].map(([x, y]) => ({ x, y, z: 1 })) },
    ] as never);
    const line = (name: string, roof: string, x: number, pitch: number, base_height: number) => ({ ...home.named('Window'), id: undefined, name, parent_element: roof, pitch, base_height,
      coordinates: [{ x: x + 0.9, y: 0, z: 1 }, { x, y: 0, z: 1 }] });
    home.store.getState().addElements([line('Flat light', 'Extension roof', 1, 0, 2.4), line('Lean-to light', 'Lean-to', 5, 10, 2.93)] as never);
    staysAsSaved(home, ['Flat light', 'Lean-to light'], 'beside a house wall');
  });

  it('leaves the windows in walls, and a window whose line the assessor has moved off its old wall', () => {
    const home = house();
    expect(move(home.store, home.named('Window'), home.named('Gable'))).toBeNull();
    const copy = duplicate(home);
    expect(move(home.store, copy, home.named('Upper'))).toBeNull();
    const other = duplicate(home);
    leftByEarlierEditor(home, other.name, 'South slope');
    home.store.getState().updateElement(other.id, { coordinates: [{ x: 3, y: 1, z: 1 }, { x: 3.9, y: 1, z: 1 }] } as never);
    staysAsSaved(home, ['Window', copy.name, other.name], 'no line on a wall');
  });

  it('leaves every window of the fitted roofs and their dormers', () => {
    const dir = join(import.meta.dirname, '../../geometry/__fixtures__/roofs');
    const roofs = readdirSync(dir).filter((file) => file.endsWith('.csv'));
    expect(roofs).toEqual(expect.arrayContaining(['bungalow_rir_rooflight.csv', 'bungalow_loft_rooflight.csv']));
    for (const file of roofs) expect(open(readFileSync(join(dir, file), 'utf8')).notices, file).not.toContain('is now drawn in roof');
  });
});

describe('a window that moves takes with it all that depends on its place, and all that is attached to it', () => {
  type Home = ReturnType<typeof house>;
  type Place = { host: string; coordinates: Element['coordinates']; base: number };
  const HOSTS = ['Front', 'Rear', 'Upper', 'Gable', 'Knee', 'South slope', 'North slope', 'Flat roof'];
  const isRoof = (host: string) => /slope|roof/.test(host);

  /** The house with no window, and a knee wall 1.3 m high on the storey above, clear of it. */
  function bare(): Home {
    const home = house();
    home.store.getState().removeElement(home.named('Window').id);
    home.store.getState().addElements([{ name: 'Knee', type: 'BuildingElementOpaque', zoneId: home.named('Front').zoneId, parent_element: null, pitch: 90, width: 4, height: 1.3, base_height: 2.4,
      coordinates: [{ x: 50, y: 0, z: 1 }, { x: 54, y: 0, z: 1 }] }] as never);
    return home;
  }

  /** Draws the window, a vent and a side fin in it, and the thermal bridges round it, as the editor does. */
  function draw(home: Home, { host, coordinates, base }: Place) {
    const { store, named } = home;
    const state = () => store.getState();
    const id = state().createPlaceholderElement(named('Front').zoneId!, 'BuildingElementTransparent');
    state().updateElement(id, { name: 'Window', parent_element: host, coordinates, ...(isRoof(host) ? {} : { pitch: 90 }) } as never);
    if (!isRoof(host)) state().updateElement(id, { width: 0.9, height: 1.1, base_height: base } as never);
    state().updateElement(id, { frame_area_fraction: 0.25, free_area_height: 1.1, max_window_open_area: 0.5 } as never);
    const { mid_height } = named('Window') as unknown as { mid_height: number };
    state().updateElement(id, { extra_json: { ...named('Window').extra_json, window_part_list: [{ mid_height_air_flow_path: mid_height }] } } as never);
    const middle = { x: coordinates.reduce((sum, p) => sum + p.x, 0) / coordinates.length, y: coordinates.reduce((sum, p) => sum + p.y, 0) / coordinates.length, z: coordinates[0]!.z };
    state().addElements([
      { name: 'Vent', type: 'Vents', area_cm2: 40, ...ventInWindow(named('Window') as never) },
      { name: 'Fin', type: 'WindowShading', zoneId: named('Front').zoneId, parent_element: 'Window', shading_type: 'sidefinleft', depth: 0.3, distance: 0.1, coordinates: [middle] },
    ] as never);
    const roof = isRoof(host);
    const { elementsById, floors, globalOrientationOffset } = state();
    const lines = roof ? proposeRoofOpeningThermalBridges(Object.values(elementsById), floors, globalOrientationOffset) : proposeFacadeOpeningThermalBridges(Object.values(elementsById), floors);
    const lintel = lines.find((l) => l.junctionCode === 'E1');
    // A sill on the floor is a wall-to-floor junction, which is the wall's: the line drawn there is a sill all the same.
    if (lintel && !lines.some((l) => l.junctionCode === 'E3')) lines.push({ ...lintel, junctionCode: 'E3', coordinates: lintel.coordinates.map((p) => ({ ...p, z: p.z - 1.1 })) as never });
    const wanted = roof ? ['R1', 'R2', 'R3'] : ['E1', 'E3', 'E4'];
    const seen: string[] = [];
    state().addElements(lines.filter((l) => wanted.includes(l.junctionCode)).map((l) => {
      const kind = String(wanted.indexOf(l.junctionCode));
      seen.push(kind);
      return { name: `Bridge ${kind} ${seen.filter((k) => k === kind).length}`, type: 'ThermalBridgeLinear', zoneId: named('Front').zoneId, parent_element: null, coordinates: l.coordinates,
        length: l.suggestedLengthM, linear_thermal_transmittance: psiTable37ForCode(l.junctionCode), extra_json: { junction_type: l.junctionCode, thermal_bridge_source: { host_wall_id: id }, floor_id: coordinates[0]!.z } };
    }) as never);
    expect(seen.sort()).toEqual(['0', '1', '2', '2']);
    state().saveToHistory('drawn');
    return home;
  }

  const NAMES = ['Window', 'Vent', 'Fin', 'Bridge 0 1', 'Bridge 1 1', 'Bridge 2 1', 'Bridge 2 2'];
  /** Every field of the window and of what is attached to it, but the ids. The two jambs have no order; a window in a wall faces as its wall. */
  const fieldsOf = (home: Home, precision = 2) => Object.fromEntries(NAMES.map((name) => {
    const element = home.named(name);
    const facing = hostFacing(element, home.store.getState().elementsById, home.store.getState().globalOrientationOffset);
    const plain = (value: unknown, key = ''): unknown => {
      if (typeof value === 'number') return Math.round(value * 10 ** precision) / 10 ** precision + 0;
      if (key === 'host_wall_id') return value === home.named('Window').id;
      if (key === 'floorId') return home.store.getState().floors.find((f) => f.id === value)?.zIndex;
      if (Array.isArray(value)) {
        const list = value.map((v) => plain(v));
        // A bridge's line has no direction.
        return name.startsWith('Bridge') && key === 'coordinates' ? list.map((v) => JSON.stringify(v)).sort() : list;
      }
      if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([k, v]) => !['id', '_v', 'zoneId', 'isPlaceholder', '_nameAutoSync'].includes(k) && v !== undefined && v !== null && v !== false).map(([k, v]) => [k, plain(v, k)]).filter(([, v]) => JSON.stringify(v) !== '{}'));
      return value;
    };
    const fields = plain({ ...element, ...facing }) as Record<string, unknown>;
    return [name, name.startsWith('Bridge 2') ? { ...fields, name: 'Jamb' } : fields] as const;
  }).sort(([, a], [, b]) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)).map(([, fields], index) => [index, fields]));
  const placeOf = (home: Home): Place => {
    const window = home.named('Window') as Element & { base_height: number };
    return { host: window.parent_element!, coordinates: window.coordinates, base: window.base_height };
  };
  const START: Place = { host: 'Front', coordinates: [{ x: 1, y: 0, z: 0 }, { x: 1.9, y: 0, z: 0 }], base: 0.9 };

  const PAIRS = HOSTS.flatMap((from) => HOSTS.filter((to) => to !== from).map((to) => [from, to] as const));
  it.each(PAIRS)('from %s to %s: every field is as one drawn there', (from, to) => {
    const first = draw(bare(), START);
    if (from !== 'Front') expect(move(first.store, first.named('Window'), first.named(from))).toBeNull();
    const home = draw(bare(), placeOf(first));
    expect(move(home.store, home.named('Window'), home.named(to))).toBeNull();
    expect(fieldsOf(home)).toEqual(fieldsOf(draw(bare(), placeOf(home))));
  });

  it.each(HOSTS.slice(1))('to %s and back to the wall it came from: the start again', (to) => {
    const home = draw(bare(), START);
    const start = fieldsOf(home);
    expect(move(home.store, home.named('Window'), home.named(to))).toBeNull();
    expect(move(home.store, home.named('Window'), home.named('Front'))).toBeNull();
    // Its place on a roof is the roof's, so it comes back to the nearest one on the wall: put where it was, it is the start.
    home.store.getState().updateElement(home.named('Window').id, { coordinates: START.coordinates } as never);
    const back = placeOf(home);
    // A wall gives its sill back; a roof or the low knee wall gives the sill the window had there.
    if (['Rear', 'Upper', 'Gable'].includes(to)) expect(back).toEqual(START);
    expect(fieldsOf(home)).toEqual(back.base === START.base ? start : fieldsOf(draw(bare(), back)));
  });

  it('keeps what the assessor typed where it is in the window', () => {
    const home = draw(bare(), START);
    const { updateElement } = home.store.getState();
    // Sill 0.9 m, head 2.0 m: a vent at 1.79 m is 0.89 of 1.1 m up, an opening at 1.23 m is 0.3 of it.
    updateElement(home.named('Vent').id, { mid_height_air_flow_path: 1.79 } as never);
    updateElement(home.named('Window').id, { mid_height: 1.23 } as never);
    move(home.store, home.named('Window'), home.named('Upper'));
    expect([home.named('Vent'), home.named('Window')]).toMatchObject([{ mid_height_air_flow_path: 4.19 }, { mid_height: 3.63 }]);
    move(home.store, home.named('Window'), home.named('South slope'));
    // The foot of the window is at 3.511 m and its rise 1.1 × sin 45° = 0.778 m.
    expect(home.named('Window')).toMatchObject({ mid_height: expect.closeTo(3.511 + 0.3 * 0.778, 1), max_window_open_area: 0.5, free_area_height: 1.1, frame_area_fraction: 0.25 });
    expect((home.named('Vent') as { mid_height_air_flow_path?: number }).mid_height_air_flow_path).toBeCloseTo(3.511 + (0.89 / 1.1) * 0.778, 2);
    expect(home.named('Fin')).toMatchObject({ depth: 0.3, distance: 0.1, shading_type: 'sidefinleft' });
  });

  it('keeps a height typed to the millimetre on a move that does not change it', () => {
    const home = draw(bare(), START);
    const { updateElement } = home.store.getState();
    updateElement(home.named('Vent').id, { mid_height_air_flow_path: 1.876 } as never);
    updateElement(home.named('Window').id, { mid_height: 1.234 } as never);
    move(home.store, home.named('Window'), home.named('Rear'));
    expect([home.named('Vent'), home.named('Window')]).toMatchObject([{ mid_height_air_flow_path: 1.876 }, { mid_height: 1.234 }]);
    // Upstairs it is worked out: 1.234 + 2.4.
    move(home.store, home.named('Window'), home.named('Upper'));
    expect(home.named('Window')).toMatchObject({ mid_height: 3.63 });
  });

  it('keeps a security risk the assessor chose, and gives a window none otherwise', () => {
    const risk = (home: Home) => home.named('Window').extra_json?.security_risk;
    const home = draw(bare(), START);
    move(home.store, home.named('Window'), home.named('Upper'));
    expect(risk(home)).toBeUndefined();
    move(home.store, home.named('Window'), home.named('Rear'));
    expect(risk(home)).toBeUndefined();
    home.store.getState().updateElement(home.named('Window').id, { extra_json: { ...home.named('Window').extra_json, security_risk: false }, _windowSecurityRiskUserOverride: true } as never);
    move(home.store, home.named('Window'), home.named('Upper'));
    move(home.store, home.named('Window'), home.named('Front'));
    expect(risk(home)).toBe(false);
  });

  it('moves each opening part and an MVHR terminal with it, and a bridge with a ψ of its own keeps it', () => {
    const home = draw(bare(), START);
    const { updateElement, addElements } = home.store.getState();
    updateElement(home.named('Window').id, { extra_json: { ...home.named('Window').extra_json, window_part_list: [{ mid_height: 1.2, free_area_height: 0.3, max_window_open_area: 0.2 }, { mid_height: 1.7, free_area_height: 0.3, max_window_open_area: 0.2 }] } } as never);
    updateElement(home.named('Bridge 0 1').id, { linear_thermal_transmittance: 0.07 } as never);
    addElements([{ name: 'Exhaust', type: 'MechanicalVentilationTerminal', terminal_type: 'exhaust', host_element: 'Window', coordinates: [{ x: 1.2, y: 0, z: 1.8 }] }] as never);
    move(home.store, home.named('Window'), home.named('Upper'));
    expect(home.named('Window').extra_json?.window_part_list).toMatchObject([{ mid_height: 3.6, free_area_height: 0.3 }, { mid_height: 4.1, free_area_height: 0.3 }]);
    expect(home.named('Exhaust')).toMatchObject({ host_element: 'Window', coordinates: [{ x: 1.2, y: 0, z: 4.2 }] });
    move(home.store, home.named('Window'), home.named('South slope'));
    expect(home.named('Bridge 0 1')).toMatchObject({ linear_thermal_transmittance: 0.07, extra_json: { junction_type: 'E1' } });
    expect(home.named('Exhaust').coordinates[0]!.z).toBeCloseTo(3.511 + (0.9 / 1.1) * 0.778, 2);
  });

  it('is one step to undo, with all it takes', () => {
    const home = draw(bare(), START);
    const start = fieldsOf(home, 4);
    move(home.store, home.named('Window'), home.named('South slope'));
    home.store.getState().saveToHistory('move');
    expect(fieldsOf(home, 4)).not.toEqual(start);
    home.store.getState().undo();
    expect(fieldsOf(home, 4)).toEqual(start);
  });

  it('a window put on another wall in any other way takes them too', () => {
    const home = draw(bare(), START);
    const { x, z } = { x: 5, z: 1 };
    home.store.getState().updateElement(home.named('Window').id, { parent_element: 'Upper', coordinates: [{ x, y: 0, z }, { x: x + 0.9, y: 0, z }], base_height: 3.5 } as never);
    expect(fieldsOf(home)).toEqual(fieldsOf(draw(bare(), placeOf(home))));
  });

  it('the open fix gives what the move gives, for all that is attached too', () => {
    const home = draw(bare(), { ...START, host: 'Upper', coordinates: START.coordinates.map((p) => ({ ...p, z: 1 })), base: 3.3 });
    const moved = draw(bare(), placeOf(home));
    expect(move(moved.store, moved.named('Window'), moved.named('South slope'))).toBeNull();
    // The roof's name on the window, and everything else as it stood on the wall.
    const csv = asEarlier(home.store.getState().generateCSV()).replace(/^(Window,.*?),Upper,/m, '$1,South slope,');
    const old = open(csv);
    expect(old.notices.match(/Window is now drawn in roof 'South slope'/g)).toHaveLength(1);
    const again = open(moved.store.getState().generateCSV());
    expect(fieldsOf(old.home)).toEqual(fieldsOf(again.home));
    expect(open(old.home.store.getState().generateCSV()).notices).not.toContain('Window');
  });

  it('a window the roof has no room for goes back to its wall on open, and each fix the notice names works', () => {
    const drawn = draw(bare(), { ...START, host: 'Upper', coordinates: START.coordinates.map((p) => ({ ...p, z: 1 })), base: 3.3 });
    const csv = asEarlier(drawn.store.getState().generateCSV()).replace(/^(Window,.*?),Upper,/m, '$1,Tiny slope,');
    const opened = () => open(csv);
    const { home, notices } = opened();
    expect(notices).toContain("Window is now in wall 'Upper', because roof 'Tiny slope' has no clear space for it: make it smaller and move it to the roof, or choose another wall or roof");
    agrees(home, 'Window', 'Upper');
    expect(fieldsOf(home)).toEqual(fieldsOf(open(drawn.store.getState().generateCSV()).home));
    expect(open(home.store.getState().generateCSV()).notices).not.toContain('Window');
    // Smaller: the slope is 1 m wide and 0.5 ÷ cos 45° = 0.71 m up.
    home.store.getState().updateElement(home.named('Window').id, { width: 0.6, height: 0.5 } as never);
    expect(move(home.store, home.named('Window'), home.named('Tiny slope'))).toBeNull();
    agrees(home, 'Window', 'Tiny slope');
    for (const host of ['Rear', 'North slope']) {
      const other = opened().home;
      expect(move(other.store, other.named('Window'), other.named(host))).toBeNull();
      agrees(other, 'Window', host);
      expect(open(other.store.getState().generateCSV()).notices).not.toContain('Window');
    }
  });
});
