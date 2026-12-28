// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { besideOnStorey, clearOfPoints } from '../../lib/roofPart';
import { isPointInPolygon2D } from '../../lib/pointInPolygon';
import type { Element } from '../../geometry/types';

const house = readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/example_semi_detached.csv'), 'utf8');
// The ground floor's rooms, joined: the house outline the editor places plant in.
const groundFloor = [
  { x: -29.7, y: -6.5 }, { x: -25.7, y: -6.5 }, { x: -25.7, y: 2.4 }, { x: -29.7, y: 2.4 },
];
const opened = () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(house);
  return store;
};
const marker = (element: Element) => element.extra_json?._default_coords;
const asMarker = (element: Element) => element.coordinates.map(({ x, y, z }) => [x, y, z].map((v) => Number(v.toFixed(3))));
const outsideTheHouse = { x: 40, y: 40, z: 0 };

describe('an element the editor adds (+ Element, To add) is placed inside the dwelling and not drawn', () => {
  it('a heat source lands inside the house outline, and keeps the mark through a preset until moved', () => {
    const store = opened();
    const id = store.getState().addMissingElement({ type: 'System', zoneId: store.getState().zones[0]!.id, path: '/HeatSourceWet' }, outsideTheHouse)!;
    const added = store.getState().elementsById[id]!;
    expect(added.coordinates).toHaveLength(1);
    expect(added.coordinates[0]!.z).toBe(0);
    expect(isPointInPolygon2D(added.coordinates[0]!, groundFloor)).toBe(true);
    expect(marker(added)).toEqual(asMarker(added));

    // A preset writes the whole extra_json: the mark stays, so the primary pipe is not measured to it.
    store.getState().updateElement(id, { extra_json: { HeatSourceWet: { hp: { type: 'HeatPump' } }, _system_source: 'presets' } });
    expect(marker(store.getState().elementsById[id]!)).toEqual(asMarker(added));
    expect(store.getState().generateCSV()).toMatch(/_default_coords/);

    // Moved by the user: its coords differ from the mark, so the converter reads where it is drawn.
    store.getState().updateElement(id, { coordinates: [{ x: -29, y: 1, z: 0 }] });
    expect(marker(store.getState().elementsById[id]!)).not.toEqual(asMarker(store.getState().elementsById[id]!));
  });

  it('+ Element adds on the storey being viewed, inside its outline; on an empty storey, on the lowest one', () => {
    const store = opened();
    const zoneId = store.getState().zones[0]!.id;
    const add = (z: number) => {
      const id = store.getState().addMissingElement({ type: 'WetEmitter', zoneId }, { ...outsideTheHouse, z }, undefined, true)!;
      return store.getState().elementsById[id]!;
    };
    // The first floor's outline is the ground floor's.
    expect(add(1).coordinates.every((p) => p.z === 1 && isPointInPolygon2D(p, groundFloor))).toBe(true);
    expect(add(5).coordinates.every((p) => p.z === 0 && isPointInPolygon2D(p, groundFloor))).toBe(true);
  });

  it('a solar panel starts as a panel on the roof, as the draw tool places one, not as a point', () => {
    const store = opened();
    const id = store.getState().addMissingElement({ type: 'OnSiteGeneration', zoneId: store.getState().zones[0]!.id }, outsideTheHouse)!;
    const added = store.getState().elementsById[id] as Element & { pitch?: number; _pvHostRoofId?: string };
    expect(added.coordinates).toHaveLength(4);
    expect(added.pitch).toBe(40);
    const host = store.getState().elementsById[added._pvHostRoofId!];
    expect(host?.name).toMatch(/^Pitched Roof/);
    expect(added.coordinates.every((p) => isPointInPolygon2D(p, host!.coordinates))).toBe(true);
  });

  it('an item added beside another (a heat source beside its system) stays where it is asked for, clear of other points', () => {
    const store = opened();
    const elements = Object.values(store.getState().elementsById);
    const free = { x: 40, y: 40, z: 0 };
    // Outside the dwelling, as an outdoor unit may be: not moved inside.
    expect(clearOfPoints(elements, '', free, null)).toEqual(free);
    const system = { id: 'sys', name: 'System', type: 'System', zoneId: 'z', coordinates: [free] } as unknown as Element;
    const moved = clearOfPoints([...elements, system], '', free, null);
    expect(moved.z).toBe(0);
    expect(Math.hypot(moved.x - free.x, moved.y - free.y)).toBeGreaterThanOrEqual(0.5);
  });

  it('an item beside a system near a wall goes to the side that is on the floor, not through the wall', () => {
    const elements = Object.values(opened().getState().elementsById);
    // The system stands 0.3 m from the east wall: the radiator's line asked for runs out of the house.
    const line = [{ x: 0.75, y: 0 }, { x: 1.75, y: 0 }];
    const beside = besideOnStorey(elements, { x: -26, y: 0, z: 0 }, line);
    expect(beside.every((p) => isPointInPolygon2D(p, groundFloor))).toBe(true);
    // No side of a small floor takes the shape: it goes inside the floor, smaller if it must. In an L, no side of it
    // crosses the notch, though each corner is on the floor.
    const room = (points: Array<[number, number]>) => points.map(([x, y], i) => {
      const [x2, y2] = points[(i + 1) % points.length]!;
      return { id: `w${i}`, name: `w${i}`, type: 'BuildingElementOpaque', pitch: 90, height: 2.5, coordinates: [{ x, y, z: 0 }, { x: x2, y: y2, z: 0 }] };
    }) as unknown as Element[];
    const heating = [{ x: 0.75, y: 0 }, { x: 2.75, y: 0 }, { x: 2.75, y: 1 }, { x: 0.75, y: 1 }];
    const square: Array<[number, number]> = [[0, 0], [4, 0], [4, 4], [0, 4]];
    const narrow: Array<[number, number]> = [[0, 0], [1, 0], [1, 1.2], [0, 1.2]];
    const ell: Array<[number, number]> = [[0, 0], [4, 0], [4, 1.2], [1.2, 1.2], [1.2, 4], [0, 4]];
    for (const [plan, x, y] of [[square, 2, 2], [square, 2, 0.5], [narrow, 0.5, 0.6], [ell, 0.6, 2], [ell, 2, 0.6], [ell, 0.6, 0.6]] as const) {
      const shape = besideOnStorey(room(plan), { x, y, z: 0 }, heating);
      const ring = plan.map(([px, py]) => ({ x: px, y: py }));
      for (const [i, p] of shape.entries()) for (let t = 0; t <= 1; t += 0.05) {
        const q = shape[(i + 1) % shape.length]!;
        expect(isPointInPolygon2D({ x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) }, ring), `${plan.length} ${x},${y} ${JSON.stringify(shape)}`).toBe(true);
      }
      expect(Math.abs(shape[1]!.x - shape[0]!.x) + Math.abs(shape[1]!.y - shape[0]!.y)).toBeGreaterThan(0.05);
    }
    // A system outside the house keeps it as asked.
    expect(besideOnStorey(elements, { x: 40, y: 40, z: 0 }, line)).toEqual([{ x: 40.75, y: 40, z: 0 }, { x: 41.75, y: 40, z: 0 }]);
  });

  it('a new system set to a storey with no floor under it goes onto that floor; one the user placed stays', () => {
    const store = opened();
    const zoneId = store.getState().zones[0]!.id;
    // A ground-floor extension, east of the house: the first floor does not reach it.
    const [a, b, c, d] = [{ x: -25.7, y: -2 }, { x: -21, y: -2 }, { x: -21, y: 2 }, { x: -25.7, y: 2 }];
    store.getState().addElements([[a, b], [b, c], [c, d], [d, a]].map((line, i) => ({
      type: 'BuildingElementOpaque', name: `Extension ${i}`, zoneId, pitch: 90, height: 2.5, width: 4, area: 10,
      coordinates: line.map((p) => ({ ...p, z: 0 })),
    })) as never);
    const inExtension = { x: -22, y: 0, z: 0 };
    const id = store.getState().addMissingElement({ type: 'System', zoneId, path: '/HeatSourceWet' }, inExtension, undefined, true)!;
    const at = () => store.getState().elementsById[id]!;
    expect(at().coordinates).toEqual([inExtension]);
    store.getState().updateElementsFloor([id], 1);
    expect(at().coordinates[0]!.z).toBe(1);
    expect(isPointInPolygon2D(at().coordinates[0]!, groundFloor)).toBe(true);
    expect(marker(at())).toEqual(asMarker(at()));

    // Two moved together do not land on one point.
    const pair = [0, 1].map((i) => store.getState().addMissingElement({ type: 'System', zoneId, path: '/HeatSourceWet' }, { ...inExtension, y: i }, undefined, true)!);
    store.getState().updateElementsFloor(pair, 1);
    const [first, second] = pair.map((each) => store.getState().elementsById[each]!.coordinates[0]!);
    expect(Math.hypot(first!.x - second!.x, first!.y - second!.y)).toBeGreaterThanOrEqual(0.5);

    store.getState().updateElement(id, { coordinates: [{ ...inExtension, z: 1 }] });
    store.getState().updateElementsFloor([id], 0);
    store.getState().updateElementsFloor([id], 1);
    expect(at().coordinates).toEqual([{ ...inExtension, z: 1 }]);
  });

  it('a second plant item is not placed on the point of the first', () => {
    const store = opened();
    const zoneId = store.getState().zones[0]!.id;
    const add = (path: string) => {
      const id = store.getState().addMissingElement({ type: 'System', zoneId, path }, outsideTheHouse)!;
      return store.getState().elementsById[id]!;
    };
    const pump = add('/HeatSourceWet');
    const tank = add('/HotWaterSource');
    expect(Math.hypot(pump.coordinates[0]!.x - tank.coordinates[0]!.x, pump.coordinates[0]!.y - tank.coordinates[0]!.y)).toBeGreaterThanOrEqual(0.5);
    expect(isPointInPolygon2D(tank.coordinates[0]!, groundFloor)).toBe(true);
  });

  it('a shower or tap from To add opens at its flow rate, the value it still needs', () => {
    const store = opened();
    const zoneId = store.getState().zones[0]!.id;
    for (const [path, subcategory] of [['/HotWaterDemand/ShowerOrBath', 'MixerShower'], ['/HotWaterDemand/Other', 'OtherWaterUseDetails']] as const) {
      const id = store.getState().addMissingElement({ type: 'HotWaterDemand', zoneId, path }, outsideTheHouse)!;
      expect((store.getState().elementsById[id] as Element & { subcategory?: string }).subcategory).toBe(subcategory);
      expect(store.getState().selection).toEqual({ type: 'global', id });
      expect(store.getState().goToRequest).toMatchObject({ id, fieldKey: 'flowrate' });
    }
    // Other elements open at the top, as before.
    const heatSource = store.getState().addMissingElement({ type: 'System', zoneId, path: '/HeatSourceWet' }, outsideTheHouse)!;
    expect(store.getState().selection).toEqual({ type: 'global', id: heatSource });
    expect(store.getState().goToRequest).toBeNull();
  });

  it('a radiator gets its default line inside the house, marked as not drawn', () => {
    const store = opened();
    const id = store.getState().addMissingElement({ type: 'WetEmitter', zoneId: store.getState().zones[0]!.id }, outsideTheHouse)!;
    const added = store.getState().elementsById[id]!;
    expect(added.coordinates).toHaveLength(2);
    expect(added.coordinates.every((p) => isPointInPolygon2D(p, groundFloor))).toBe(true);
    expect(marker(added)).toEqual(asMarker(added));
  });
});

describe('a radiator saved on the line the heating system gave it', () => {
  // Zone 1 circuit is at (-29.186, 3.155) on floor 0: the add put the line 0.75 m to 1.75 m east of it.
  const saved = (coords: string) => house.replace(
    /^Radiator,Zone 1,WetEmitter,radiator,,1,Zone 1 circuit,.*$/m,
    `Radiator,Zone 1,WetEmitter,radiator,,8,Zone 1 circuit,,"${coords}","{""product_id"":650047}"`,
  );
  const radiator = (store: ReturnType<typeof createGeometryStore>) =>
    Object.values(store.getState().elementsById).find((e) => e.name === 'Radiator')!;
  const notice = (notices: string[]) => notices.find((n) => n.startsWith('Opening the model'))?.split('\n')[1] ?? '';

  it('is marked not drawn on open, and the open notice lists it', () => {
    const csv = saved('-28.436,3.155,0.000|-27.436,3.155,0.000');
    expect(csv).not.toBe(house);
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = store.getState().loadFromCSV(csv);
    expect(marker(radiator(store))).toEqual([[-28.436, 3.155, 0], [-27.436, 3.155, 0]]);
    expect(notice(notices)).toContain('Radiator line is now not drawn');

    // Saved and opened again, it changes nothing.
    const again = createGeometryStore({ defaultDefaultsPath: null });
    expect(notice(again.getState().loadFromCSV(store.getState().generateCSV()).notices)).not.toContain('Radiator line');
  });

  it('keeps a line the user moved or resized as drawn, and leaves a one-unit radiator as saved', () => {
    const added = '-28.436,3.155,0.000|-27.436,3.155,0.000';
    for (const csv of [
      saved('-28.436,2.655,0.000|-27.436,2.655,0.000'),
      saved('-28.436,3.155,0.000|-27.236,3.155,0.000'),
      saved(added).replace(`Radiator,Zone 1,WetEmitter,radiator,,8,`, 'Radiator,Zone 1,WetEmitter,radiator,,1,'),
    ]) {
      const coords = csv.match(/^Radiator,.*$/m)![0];
      const store = createGeometryStore({ defaultDefaultsPath: null });
      const { notices } = store.getState().loadFromCSV(csv);
      expect(marker(radiator(store)), coords).toBeUndefined();
      expect(notice(notices), coords).not.toContain('Radiator line');
    }
  });
});

describe('underfloor heating saved on the strip an older radiator change gave it', () => {
  // The radiator's 1.44 m line, made 0.2 m wide when changed to underfloor heating: it ran at 0.29 m².
  const strip = '-27.766,-6.105,1.000|-26.326,-6.105,1.000|-26.326,-6.305,1.000|-27.766,-6.305,1.000';
  const saved = (coords: string) => house.replace(
    /^Radiator,Zone 1,WetEmitter,radiator,,1,Zone 1 circuit,.*$/m,
    `Hall UFH,Zone 1,WetEmitter,ufh,0.288,,Zone 1 circuit,,"${coords}","{""equivalent_specific_thermal_mass"":95,""system_performance_factor"":4.8}"`,
  );
  const emitter = (store: ReturnType<typeof createGeometryStore>, name: string) =>
    Object.values(store.getState().elementsById).find((e) => e.name === name)!;
  const notice = (notices: string[]) => notices.find((n) => n.startsWith('Opening the model')) ?? '';

  it('is marked not drawn on open, and the open notice lists it', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = store.getState().loadFromCSV(saved(strip));
    const ufh = emitter(store, 'Hall UFH');
    expect(ufh.coordinates).toHaveLength(4);
    expect(marker(ufh)).toEqual(asMarker(ufh));
    expect(notice(notices)).toContain('Hall UFH outline is now not drawn, because it is still the 0.2 m wide strip that an older version of Vulcan made from a radiator line');
    // The drawn underfloor heating keeps its outline as drawn.
    expect(marker(emitter(store, 'Underfloor Heating'))).toBeUndefined();
    expect(store.getState().generateCSV()).toMatch(/^Hall UFH,.*_default_coords/m);

    // Saved and opened again, it changes nothing.
    const again = createGeometryStore({ defaultDefaultsPath: null });
    expect(notice(again.getState().loadFromCSV(store.getState().generateCSV()).notices)).not.toContain('Hall UFH outline');
  });

  it('keeps an outline the user resized as drawn, and a 0.2 m square, which no radiator line made', () => {
    const wider = '-27.766,-6.105,1.000|-26.326,-6.105,1.000|-26.326,-6.505,1.000|-27.766,-6.505,1.000';
    const square = '-27.766,-6.105,1.000|-27.566,-6.105,1.000|-27.566,-6.305,1.000|-27.766,-6.305,1.000';
    for (const coords of [wider, square]) {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      const { notices } = store.getState().loadFromCSV(saved(coords));
      expect(marker(emitter(store, 'Hall UFH')), coords).toBeUndefined();
      expect(notice(notices), coords).not.toContain('Hall UFH outline');
    }
  });
});

describe('a To add row for a system the model holds with no inputs yet', () => {
  it('selects that system again, so a second click on "+ Hot water source" or "+ Space heating" adds no copy', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 0, height: 0, volume: 0 });
    store.getState().addZone({ name: 'Zone 2', floorArea: 0, height: 0, volume: 0 });
    const [zone1, zone2] = store.getState().zones.map((zone) => zone.id);
    const systems = (subcategory: string) => Object.values(store.getState().elementsById)
      .filter((el) => el.type === 'System' && (el as { subcategory?: string }).subcategory === subcategory);

    const hotWater = store.getState().addMissingElement({ type: 'System', zoneId: zone1, path: '/HotWaterSource' }, outsideTheHouse)!;
    store.getState().clearSelection();
    expect(store.getState().addMissingElement({ type: 'System', zoneId: zone1, path: '/HotWaterSource' }, outsideTheHouse)).toBe(hotWater);
    expect(systems('HotWaterSource')).toHaveLength(1);
    expect(store.getState().selection).toMatchObject({ id: hotWater });

    // Space heating is a row per zone: another zone's row adds its own.
    const heating = store.getState().addMissingElement({ type: 'System', zoneId: zone1, path: '/Zone/Zone 1/SpaceHeatSystem' }, outsideTheHouse)!;
    expect(store.getState().addMissingElement({ type: 'System', zoneId: zone1, path: '/Zone/Zone 1/SpaceHeatSystem' }, outsideTheHouse)).toBe(heating);
    expect(store.getState().addMissingElement({ type: 'System', zoneId: zone2, path: '/Zone/Zone 2/SpaceHeatSystem' }, outsideTheHouse)).not.toBe(heating);
    expect(systems('SpaceHeatSystem')).toHaveLength(2);
  });
});
