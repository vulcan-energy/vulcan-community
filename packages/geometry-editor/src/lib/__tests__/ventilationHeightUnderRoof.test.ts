// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The ventilation zone height under a heated roof: from the base of the lowest floor to the top of the heated
// space, where HEM puts its highest leak ("at the Height of the Ventilation Zone in the roof", ventilation.rs
// `make_leak_objects`), and never less than the storeys give.
// The home: 10 × 6 m, walls 2.5 m, a gable roof at 45° over the 6 m: it rises 6 / 2 × tan 45° = 3 m, to 5.5 m.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../../stores/geometryStore';
import { canonicalGeometrySchemaPort } from '../geometrySchemaPort';
import type { BuildingElementOpaque } from '../../geometry/types';
import { withWriterRow } from '../../geometry/io/openFixes';
import { buildDormerBundleDraft } from '../dormerGeometry';
import { detachPart, drawHemieBundle, getHemieBundle, ROOF_USE_KEY, type BayParameters } from '../hemieBundles';
import { drawRoofPart, partRoofParameters, roofParameters, type RoofParameters } from '../roofPart';
import { heatedRoofTops } from '../roofPartSpace';
import { calculateSuggestedVentilationBaseHeight, calculateSuggestedVentilationHeight, storeyStackHeight } from '../zoneDerivation';
import { asOlderWriter } from './olderWriter';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();

type Store = ReturnType<typeof createGeometryStore>;
type Ring = Array<[number, number]>;
const KEY = 'AirPermeability_ventilation_zone_height';
const HOUSE: Ring = [[0, 0], [10, 0], [10, 6], [0, 6]];
const els = (store: Store) => Object.values(store.getState().elementsById);
const heightOf = (store: Store) => calculateSuggestedVentilationHeight(els(store), store.getState().floors);
const savedHeight = (csv: string) => Number(new RegExp(`^${KEY},([^,]*)`, 'm').exec(csv)?.[1]);
const withHeight = (csv: string, height: number) => csv.replace(new RegExp(`^${KEY},[^,]*`, 'm'), `${KEY},${height}`);
const open = (csv: string) => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const { notices } = store.getState().loadFromCSV(csv);
  return { store, notices: notices.join('\n') };
};
const turn = ([x, y]: [number, number], deg: number): [number, number] => {
  const t = (deg * Math.PI) / 180;
  return [Math.round((x * Math.cos(t) - y * Math.sin(t)) * 100) / 100, Math.round((x * Math.sin(t) + y * Math.cos(t)) * 100) / 100];
};

/** A storey's walls and floor on `ring`, in a zone of its own when `zone` names one. */
function storey(store: Store, name: string, ring: Ring, { height = 2.5, zone = 'Zone 1', base = 0, level = 0, floor = true }: { height?: number; zone?: string; base?: number; level?: number; floor?: boolean } = {}) {
  if (!store.getState().zones.some((z) => z.name === zone)) store.getState().addZone({ name: zone, floorArea: 0, height: 0, volume: 0 });
  const zoneId = store.getState().zones.find((z) => z.name === zone)!.id;
  store.getState().addElements([
    ...ring.map(([x, y], i) => {
      const [bx, by] = ring[(i + 1) % ring.length]!;
      return { name: `${name} ${i}`, type: 'BuildingElementOpaque', zoneId, parent_element: null, pitch: 90, height, base_height: base, coordinates: [{ x, y, z: level }, { x: bx, y: by, z: level }] };
    }),
    ...(floor ? [{ name: `${name} floor`, type: 'BuildingElementGround', zoneId, parent_element: null, coordinates: ring.map(([x, y]) => ({ x, y, z: level })) }] : []),
  ] as never);
}
function roof(store: Store, at: [number, number], p: Partial<RoofParameters>) {
  const done = drawRoofPart(store.getState(), { level: 0, at: { x: at[0], y: at[1] }, pitchChoice: 45, ...p });
  if ('problem' in done) throw new Error(done.problem);
  return done.anchorId;
}
const house = (p: Partial<RoofParameters>, deg = 0, walls: Parameters<typeof storey>[3] = {}): Store => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  storey(store, 'Wall', HOUSE.map((q) => turn(q, deg)), walls);
  roof(store, turn([5, 3], deg), p);
  return store;
};

const VAULT = { use: 'vaulted' } as const;
/** Knee walls 0.9 m, a max ceiling height of 2.4 m and a flat ceiling 2 m wide. */
const ROOM = { use: 'room', kneeWallHeight: 0.9, maxCeilingHeight: 2.4, ceilingWidth: 2, pitchChoice: undefined } as const;
const NOTICE = (from: number, to: number) => `Ventilation zone height changed from ${from} m to ${to} m, because it goes from the lowest floor to the top of the heated space`;
const fixture = (path: string) => readFileSync(resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures', path), 'utf8');

describe('the ventilation zone height under a fitted roof', () => {
  it('a vaulted ceiling: 2.5 m walls and a 3 m rise give 5.5 m, at every bearing', () => {
    for (const deg of [0, 17, 45, 90, 133.7]) {
      const height = heightOf(house(VAULT, deg));
      // A plan rounded to the centimetre moves the ridge by up to a centimetre.
      expect([deg, height > 5.485 && height < 5.515]).toEqual([deg, true]);
    }
    expect(heightOf(house(VAULT))).toBe(5.5);
  });

  it('a loft: the storey only, 2.5 m', () => {
    expect(heightOf(house({ use: 'loft' }))).toBe(2.5);
  });

  it('a room in the roof under a flat ceiling: the storeys, its floor plus its max ceiling height, at every bearing', () => {
    for (const deg of [0, 17, 45, 90, 133.7]) {
      const store = house(ROOM, deg);
      const eaves = els(store).map((e) => roofParameters(e)?.eaves).find((v) => v !== undefined)!;
      expect([deg, heightOf(store)]).toEqual([deg, Math.round((eaves + 2.4) * 100) / 100]);
      expect([deg, heightOf(store)]).toEqual([deg, storeyStackHeight(els(store), store.getState().floors)]);
    }
  });

  it('a room whose main slope runs on past a lower slope: to the top of that slope', () => {
    // The knee wall tops are at 3.6 m, and the main slope rises 6 m × tan 25.41° = 2.85 m from them: 6.45 m.
    // The storeys give 3.1 + 2.4 = 5.5 m.
    expect(heightOf(open(fixture('rooms_per_part/lower_slope_beside_room.csv')).store)).toBe(6.45);
  });

  it('a dormer changes nothing, and its flat roof is not the top', () => {
    const roofs = (name: string) => heightOf(open(readFileSync(resolve(__dirname, `../../geometry/__fixtures__/roofs/bungalow_${name}.csv`), 'utf8')).store);
    // 2.4 m walls, 7.12 m deep at 30°: 2.4 + 3.56 × tan 30° = 4.455 m, to the centimetre.
    expect([roofs('vault'), roofs('vault_dormer')]).toEqual([4.46, 4.46]);
  });

  it('a dormer asked for a front higher than the ridge: it stops at the ridge, so the height stays 5.5 m', () => {
    for (const dormerType of ['flat', 'mono-pitch', 'gable-front', 'hip'] as const) {
      const store = house(VAULT);
      const slope = els(store).find((e) => getHemieBundle(e)?.role.startsWith('slope') && Math.min(...e.coordinates.map((q) => q.y)) < 0.01) as BuildingElementOpaque;
      const draft = buildDormerBundleDraft({ host: slope, dormerType, windowCenterPlanPoint: { x: 5, y: 1 }, existingNames: [], existingBundleNames: [], globalOrientationOffset: 0, elements: els(store),
        placementDefaults: { dormerWidth: 2, frontWallHeight: 9 } })!;
      store.getState().addElements(draft.members.map((m) => ({ ...m.updates, name: m.name, type: m.type, zoneId: slope.zoneId, parent_element: m.parent })) as never);
      const top = Math.max(...draft.members.map(({ updates }) => updates as BuildingElementOpaque)
        .filter((m) => m.coordinates.length > 2).map((m) => m.base_height! + m.height! * Math.sin((m.pitch! * Math.PI) / 180)));
      expect([dormerType, top > 5.2 && top < 5.51, heightOf(store)]).toEqual([dormerType, true, 5.5]);
    }
  });

  it('a room shorter than its roof: to its own ceiling, not to the ridge of the loft beside it', () => {
    const store = house({ ...ROOM, roomLength: 4 });
    // The loft beside the room is under the same slopes.
    expect(els(store).some((e) => (e as BuildingElementOpaque).is_unheated_pitched_roof)).toBe(true);
    // The 2.5 m storey, the 0.25 m floor zone under the room, and the room's 2.4 m: 5.15 m.
    expect(heightOf(store)).toBe(5.15);
  });

  it('a basement: from its floor when it is heated, from the ground floor when it is not', () => {
    // The basement's 2.2 m and the 0.25 m floor zone over it, under the home's 5.5 m: 7.95 m.
    for (const [floor, height] of [[true, 7.95], [false, 5.5]] as const) {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      storey(store, 'Basement', HOUSE, { level: -1, base: -2.2, height: 2.2, floor });
      storey(store, 'Wall', HOUSE);
      roof(store, [5, 3], VAULT);
      expect([floor, heightOf(store)]).toEqual([floor, height]);
    }
  });

  it('two zones and a flat roof on part: the highest top over the lowest floor of the home', () => {
    const store = house(VAULT);
    storey(store, 'Annex', [[14, 0], [18, 0], [18, 4], [14, 4]], { zone: 'Zone 2', height: 2.3 });
    roof(store, [16, 2], { flat: true, pitchChoice: undefined });
    expect(heightOf(store)).toBe(5.5);
  });

  it('a low vault beside a higher storey: never less than the storeys give', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    storey(store, 'Wall', HOUSE);
    store.getState().copyStorey(0, 1);
    const two = heightOf(store);
    expect(two).toBeGreaterThanOrEqual(5);
    // 4 m deep at 10°: its ridge is at 2.5 + 2 × tan 10° = 2.85 m.
    storey(store, 'Annex', [[14, 0], [20, 0], [20, 4], [14, 4]]);
    roof(store, [16, 2], { ...VAULT, pitchChoice: 10 });
    expect(heightOf(store)).toBe(two);
  });

  it('a raised storey: measured from the base of the lowest floor, wherever that is', () => {
    // The whole home 0.4 m up: the ridge is at 5.9 m, and the height is still 5.5 m.
    expect(heightOf(house(VAULT, 0, { base: 0.4 }))).toBe(5.5);
  });

  it('the ventilation zone base height does not follow the roof', () => {
    // A flat on the third storey whose own storeys below are not drawn: 2 × its 2.5 m storey, not 2 × 5.5 m.
    const store = house(VAULT);
    expect(calculateSuggestedVentilationBaseHeight(els(store), store.getState().floors, { buildType: 'flat', storeyOfDwelling: 3, storeysInDwelling: 1 })).toBe(5);
  });
});

describe('a bay’s roof', () => {
  it('adds nothing to the height when fitted; once detached, its slopes are drawn by hand and it goes to their top', () => {
    // The home under a cold loft, and a bay of 2.4 × 1.5 m whose heated slopes reach 2.5 + 1.2 × tan 35° = 3.34 m.
    const store = house({ use: 'loft' });
    const bay = drawHemieBundle(store.getState(), 'bay', els(store).find((e) => e.name === 'Wall 0') as BuildingElementOpaque, { centre: 5, openingWidth: 2.4, depth: 1.5 } as BayParameters);
    if ('problem' in bay) throw new Error(bay.problem);
    const drawn = drawRoofPart(store.getState(), { ...partRoofParameters(els(store), getHemieBundle(store.getState().elementsById[bay.anchorId])!.bundle_id)!, pitchChoice: 35 });
    if ('problem' in drawn) throw new Error(drawn.problem);
    expect(heightOf(store)).toBe(2.5);
    detachPart(store, store.getState().elementsById[drawn.anchorId]!);
    detachPart(store, store.getState().elementsById[bay.anchorId]!);
    expect(els(store).filter((e) => getHemieBundle(e)?.kind === 'bay')).toEqual([]);
    // Detach writes no Use on a bay's slopes, so no rule can take them for a room or a vault.
    expect(els(store).filter((e) => e.extra_json?.[ROOF_USE_KEY])).toEqual([]);
    expect(heatedRoofTops(els(store))).toEqual([]);
    expect(heightOf(store)).toBe(3.59);
  });
});

describe('a saved ventilation zone height', () => {
  it('a file of writer 34 is corrected; one of writer 35 keeps the same height as typed', () => {
    const csv = withHeight(house(VAULT).getState().generateCSV(), 2.5);
    const [before, after] = [34, 35].map((writer) => open(withWriterRow(csv, writer)));
    expect(before!.notices).toContain(NOTICE(2.5, 5.5));
    expect(savedHeight(before!.store.getState().generateCSV())).toBe(5.5);
    expect(after!.notices).not.toContain('Ventilation zone height');
    expect(savedHeight(after!.store.getState().generateCSV())).toBe(2.5);
  });

  it('the height an earlier Vulcan worked out is worked out again, and the notice gives both values', () => {
    const saved = asOlderWriter(withHeight(house(VAULT).getState().generateCSV(), 2.5));
    const { store, notices } = open(saved);
    expect(notices).toContain(NOTICE(2.5, 5.5));
    expect(store.getState().complianceSettings.AirPermeability_ventilation_zone_height).toBeUndefined();
    const again = store.getState().generateCSV();
    expect(savedHeight(again)).toBe(5.5);
    // Save, then open: nothing left to say.
    expect(open(again).notices).not.toContain('Ventilation zone height');
  });

  it('a typed height stays, from an earlier Vulcan and from this one, the storeys’ own height too', () => {
    const csv = house(VAULT).getState().generateCSV();
    for (const file of [asOlderWriter(withHeight(csv, 4.2)), withHeight(csv, 4.2), withHeight(csv, 2.5)]) {
      const { store, notices } = open(file);
      expect(savedHeight(store.getState().generateCSV())).toBe(savedHeight(file));
      expect(notices).not.toContain('Ventilation zone height');
    }
  });

  it('a derived height is still derived after a save at every bearing, and follows the next edit', () => {
    for (const deg of [0, 17, 45, 133.7]) for (const p of [VAULT, ROOM]) {
      const { store } = open(house(p, deg).getState().generateCSV());
      expect([deg, p.use, store.getState().complianceSettings.AirPermeability_ventilation_zone_height]).toEqual([deg, p.use, undefined]);
    }
  });

  it('a raised storey’s typed base is read with it: its derived height stays derived', () => {
    const store = house(VAULT);
    store.getState().updateFloor(store.getState().floors.find((f) => f.zIndex === 0)!.id, { baseHeight: 0.3, baseHeightUserOverride: true });
    const opened = open(store.getState().generateCSV());
    expect(opened.store.getState().complianceSettings.AirPermeability_ventilation_zone_height).toBeUndefined();
    expect(heightOf(opened.store)).toBe(heightOf(store));
  });

  it('an existing building’s height is its converter’s: an earlier Vulcan’s is left out, with a line', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: {
      ...canonicalGeometrySchemaPort, targetSchemaMode: () => 'fhs' as const, targetRules: () => ({ derivedMetadataRows: [KEY] }),
    } });
    const { notices } = store.getState().loadFromCSV(asOlderWriter(withHeight(house(VAULT).getState().generateCSV(), 2.5)));
    expect(notices.join('\n')).toContain('Ventilation zone height (2.5 m) is left out, because an earlier Vulcan worked it out from the storey heights, and the run works it out from the drawing');
    expect(store.getState().generateCSV()).not.toMatch(new RegExp(`^${KEY},\\d`, 'm'));
  });
});
