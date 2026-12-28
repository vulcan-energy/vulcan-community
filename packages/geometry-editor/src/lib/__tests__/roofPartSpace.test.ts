// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The roofs fidelity models: an 11.08 × 7.12 m bungalow, walls 2.4 m, with a roof part drawn by
// drawRoofPart. A room in the roof has knee walls 0.9 m, a max ceiling height of 2.4 m and a flat
// ceiling 2.0 m wide, so each slope runs (7.12 − 2.0) / 2 = 2.56 m in plan.

import { withEffectiveStoreyHeights } from '../zoneDerivation';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { calculateSuggestedVentilationHeight, deriveZoneProperties } from '../zoneDerivation';
import { pointInsidePolygon, roofPartSpaces } from '../roofPartSpace';
import { validateZone } from '../../geometry/validation/validateZone';
import { getHemieBundle } from '../hemieBundles';
import { drawRoofPart, roofParameters, type RoofParameters } from '../roofPart';
import { getUnheatedPitchedRoofCeilingElevationM } from '../unheatedPitchedRoofCeiling';
import { registerFakeFabricPresets } from './fakeFabricPresets';

// The converter's floor zone: fitting a room in the roof keeps the ceiling height below it.
registerFakeFabricPresets();

const load = (name: string) => {
  const store = createGeometryStore();
  store.getState().loadFromCSV(readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/roofs', `bungalow_${name}.csv`), 'utf8'));
  const state = store.getState();
  const elements = Object.values(state.elementsById) as Element[];
  const zone = state.zones[0]!;
  return { store, state, elements, zone, derived: deriveZoneProperties({ ...zone, _floorAreaUserOverride: false, _heightUserOverride: false }, elements, state.floors) };
};

// The storey: 78.89 m² × 2.4 m.
const STOREY_AREA = 78.89;
const STOREY_VOLUME = 78.89 * 2.4;

describe('a roof part adds its heated space to the zone', () => {
  it('a gable-ended room in the roof adds its floor and the volume under its slopes, once', () => {
    // Section: two slopes 2.56 m wide from 0.9 to 2.4 m, and the flat ceiling 2.0 m wide at 2.4 m.
    const section = 2 * 2.56 * (0.9 + 2.4) / 2 + 2.0 * 2.4;
    const { derived } = load('rir_gable');
    expect(derived.floorArea).toBeCloseTo(STOREY_AREA + 7.12 * 11.08, 1); // 157.8
    expect(derived.volume).toBeCloseTo(STOREY_VOLUME + section * 11.08, 0); // 336.1
  });

  it('a floor drawn in the room is the room’s: no second floor area, no storey height applied', () => {
    const { derived } = load('rir_gable_floor');
    expect(derived.floorArea).toBeCloseTo(157.78, 1);
    // Not 157.78 × 2.4 = 378.7.
    expect(derived.volume).toBeCloseTo(336.1, 0);
  });

  it('walls or a typed height on the room’s level change neither the storey height nor the room’s', () => {
    // A 2.0 m partition drawn in the room, then a 2.0 m height typed for its level instead.
    const walled = load('rir_gable_floor');
    walled.store.getState().addElements([{
      name: 'Partition', type: 'BuildingElementAdjacentConditionedSpace', zoneId: walled.zone.id, parent_element: null, pitch: 90,
      width: 3, height: 2.0, area: 6, base_height: 2.4, coordinates: [{ x: -2, y: -3, z: 1 }, { x: 1, y: -3, z: 1 }],
    }] as never);
    const typed = load('rir_gable_floor');
    typed.store.setState({ floors: typed.store.getState().floors.map((f) => (f.zIndex === 1 ? { ...f, height: 2.0, heightUserOverride: true } : f)) });
    for (const { store, zone } of [walled, typed]) {
      const state = store.getState();
      const elements = Object.values(state.elementsById) as Element[];
      const derived = deriveZoneProperties({ ...zone, _floorAreaUserOverride: false, _heightUserOverride: false }, elements, state.floors);
      // The mean height of the drawing: 336.13 m³ over 157.78 m².
      expect([derived.height, derived._storeyHeight]).toEqual([2.13, 2.4]);
      expect(derived.volume).toBeCloseTo(336.1, 0);
      expect(calculateSuggestedVentilationHeight(elements, state.floors)).toBe(4.8);
    }
  });

  it('a typed floor area (space labels) takes the mean height of the drawing, room in the roof included', () => {
    const { zone, elements, state } = load('rir_gable');
    const derived = deriveZoneProperties({ ...zone, floorArea: 120, _floorAreaUserOverride: true }, elements, state.floors);
    expect(derived.floorArea).toBeUndefined();
    // The drawing: 157.77 m² and 336.1 m³ (storeys at the storey height and the room's own volume).
    expect(derived.volume).toBeCloseTo((120 * 336.1) / 157.77, 0);
  });

  it('a room between set-in walls adds the room, not the voids behind its knee walls', () => {
    // 5.0 m wide, knee walls 1.0 m, ceiling 1.5 m wide at 2.4 m.
    const section = 2 * ((5 - 1.5) / 2) * (1.0 + 2.4) / 2 + 1.5 * 2.4;
    const { derived } = load('rir_setin');
    expect(derived.floorArea).toBeCloseTo(STOREY_AREA + 5 * 11.08, 1); // 134.3
    expect(derived.volume).toBeCloseTo(STOREY_VOLUME + section * 11.08, 0); // 295.2
  });

  it('a hipped room in the roof adds the whole footprint and the volume under its hipped slopes', () => {
    // Height 0.9 m plus tan θ times the distance in from the outline, capped at 2.4 m:
    // 0.9 A + tan θ ∫₀^2.56 (L − 2t)(W − 2t) dt.
    const [L, W, a, tan] = [11.08, 7.12, 2.56, 1.5 / 2.56];
    const room = 0.9 * L * W + tan * (L * W * a - (L + W) * a * a + (4 * a ** 3) / 3);
    const { derived } = load('rir_hip');
    expect(derived.floorArea).toBeCloseTo(157.78, 1);
    expect(derived.volume).toBeCloseTo(STOREY_VOLUME + room, 0); // 321.9
  });

  it('a vaulted ceiling adds the volume under its slopes, not a floor', () => {
    // 30°: ridge 3.56 tan 30° = 2.055 m above the wall tops; the triangle times the length.
    const under = (7.12 * 3.56 * Math.tan(Math.PI / 6)) / 2 * 11.08;
    const { derived } = load('vault');
    expect(derived.floorArea).toBeCloseTo(STOREY_AREA, 2);
    expect(derived.volume).toBeCloseTo(STOREY_VOLUME + under, 0); // 270.4
  });

  it('a file saved before the room counted loads with the room: its area and height were derived, not typed', () => {
    // The file holds 78.89 m², 189.34 m³ and a ventilation zone height of 2.4 m.
    const { store } = load('rir_gable');
    const csv = store.getState().generateCSV({ allowUnresolvedMigration: true });
    expect(csv).toContain('Zone 1,Zone,336.13,157.78,2.13,');
    expect(csv).toContain('AirPermeability_ventilation_zone_height,4.8,');
    expect(csv).not.toContain('_floor_area_user_override');
  });

  it('an unlabelled file saved before the room counted gives the room to the rest of the dwelling', () => {
    // The file's split, living 50 + rest 28.89, summed to the 78.89 m² without the room.
    const store = createGeometryStore();
    const loaded = store.getState().loadFromCSV(readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/roofs', 'bungalow_rir_gable.csv'), 'utf8'));
    const zone = store.getState().zones[0]!;
    expect([zone.floorArea, zone.livingroom_area, zone.restofdwelling_area]).toEqual([157.78, 50, 107.78]);
    expect(validateZone(zone, { floors: [], complianceValidationEnabled: true, primaryFhsZoneId: zone.id, simplifiedThermalBridgingOffered: true, constructionBands: false }).issues.map((i) => i.message)).toEqual([]);
    // The opening notice names the changed value; the converter sends it as HEM:EPC's
    // restofdwelling_area, living and rest together the dwelling's floor area.
    expect(JSON.stringify(loaded.notices)).toContain('107.78');
    expect(store.getState().generateCSV({ allowUnresolvedMigration: true })).toContain('Zone 1,Zone,336.13,157.78,2.13,TRUE,50,107.78');
  });

  it('a loft adds nothing', () => {
    const { elements, derived } = load('mansard');
    expect(roofPartSpaces(elements)).toEqual([]);
    expect(derived.volume).toBeCloseTo(STOREY_VOLUME, 2);
  });

  it('the ventilation zone height goes to the top of the heated space: the room’s 2.4 m over the storey’s, or the vault’s ridge', () => {
    for (const model of ['rir_gable', 'rir_gable_floor', 'rir_setin', 'rir_hip']) {
      const { elements, state } = load(model);
      expect(calculateSuggestedVentilationHeight(elements, state.floors), model).toBe(4.8);
    }
    const { elements, state } = load('vault');
    // 2.4 m walls and half of 7.12 m at 30°: 2.4 + 3.56 × tan 30° = 4.455 m.
    expect(calculateSuggestedVentilationHeight(elements, state.floors)).toBe(4.46);
  });

  it('a lower extension beside the bungalow stands at its own walls, with or without a floor drawn in the room', () => {
    // A 4 x 3 m extension with 2.2 m walls on the north side. By hand 336.13 + 12 x 2.2 = 362.53 m³
    // (before: 364.93 m³, the extension at the 2.4 m storey height).
    const at = (x: number, y: number) => ({ x, y, z: 0 });
    const wall = (id: string, a: [number, number], b: [number, number]) => ({
      id, name: id, zoneId: 'zone-1', type: 'BuildingElementOpaque', pitch: 90, height: 2.2,
      width: Math.hypot(b[0] - a[0], b[1] - a[1]), coordinates: [at(...a), at(...b)],
    }) as unknown as Element;
    for (const model of ['rir_gable', 'rir_gable_floor']) {
      const { elements, state, zone } = load(model);
      const extension = [
        wall('ext-e', [2, 2.46], [2, 5.46]), wall('ext-n', [2, 5.46], [-2, 5.46]), wall('ext-w', [-2, 5.46], [-2, 2.46]),
        { id: 'ext-floor', name: 'ext-floor', zoneId: zone.id, type: 'BuildingElementGround', coordinates: [at(-2, 2.46), at(2, 2.46), at(2, 5.46), at(-2, 5.46)] } as unknown as Element,
      ].map((el) => ({ ...el, zoneId: zone.id }) as Element);
      const derived = deriveZoneProperties({ ...zone, _floorAreaUserOverride: false, _heightUserOverride: false }, [...elements, ...extension], state.floors);
      expect(Math.abs(derived.volume! - 362.53), model).toBeLessThanOrEqual(169.78 * 0.005);
    }
  });
});

/** The model with its roof part taken off and drawn again, as the Roof panel draws it. */
const redraw = (name: string, change: Partial<RoofParameters> = {}) => {
  const { store, state } = load(name);
  const all = Object.values(state.elementsById) as Element[];
  const anchor = all.find((e) => getHemieBundle(e)?.parameters)!;
  const parameters = { ...roofParameters(anchor)!, ...change };
  for (const e of all) if (getHemieBundle(e)?.kind === 'roof') store.getState().removeElement(e.id);
  const result = drawRoofPart(store.getState(), parameters);
  expect('anchorId' in result, JSON.stringify(result)).toBe(true);
  const elements = Object.values(store.getState().elementsById) as Element[];
  const byRole = (prefix: string) => elements.filter((e) => getHemieBundle(e)?.role.startsWith(prefix));
  return { elements, byRole, storeyWall: (wall: string) => elements.find((e) => e.name === wall)! };
};
describe('a roof part’s walls', () => {
  it('a vaulted ceiling draws its gables: the full triangle over the storey walls', () => {
    const { byRole } = redraw('vault');
    const gables = byRole('gable:');
    // 7.12 m wide, 3.56 tan 30° = 2.055 m at the ridge: 7.32 m² each, 14.6 m² in all.
    expect(gables.map((g) => g.name).sort()).toEqual(['Roof 1 Wall (E) gable', 'Roof 1 Wall (W) gable']);
    for (const g of gables) {
      expect((g as { area: number }).area).toBeCloseTo((7.12 * 3.56 * Math.tan(Math.PI / 6)) / 2, 1);
      expect((g as { base_height: number }).base_height).toBe(2.4);
    }
  });

  it('knee walls on common walls and gables take the fabric of the storey wall they continue', () => {
    const { byRole, storeyWall } = redraw('rir_gable');
    const fabric = (e: Element) => ({ ...e.extra_json, hemie_bundle: undefined, geometry_face: undefined, _name_auto_sync: undefined });
    for (const [role, wall] of [['knee:Wall (S)', 'Wall (S)'], ['knee:Wall (N)', 'Wall (N)'], ['gable:Wall (E)', 'Wall (E)'], ['gable:Wall (W)', 'Wall (W)']]) {
      const [member] = byRole(role);
      expect(fabric(member!), role).toEqual(fabric(storeyWall(wall)));
      expect(member!.extra_json?.u_value, role).toBe(0.18);
    }
  });

  it('set-in knee walls, sheltered by the roof void, keep their own fabric', () => {
    const { byRole } = redraw('rir_setin');
    for (const knee of byRole('knee:')) expect(knee.extra_json?.u_value).toBeUndefined();
    for (const gable of byRole('gable:')) expect(gable.extra_json?.u_value).toBe(0.18);
  });
});

describe('the 3D view’s loft ceilings under a roof part', () => {
  // Over a room’s flat ceiling: the storey’s wall tops, 2.4 m, plus the room’s 2.4 m. Behind set-in
  // knee walls, and in a loft: the storey’s wall tops.
  const ceilings = (name: string) => {
    const { elements, state } = load(name);
    return Object.fromEntries(elements.flatMap((e) => (e.type === 'BuildingElementOpaque' && e.is_unheated_pitched_roof && e.coordinates.length >= 3
      ? [[e.name, getUnheatedPitchedRoofCeilingElevationM(e, elements, withEffectiveStoreyHeights(state.floors, elements)).value]]
      : [])));
  };

  it('a hipped room’s ceiling slopes sit at 4.8 m, not 0', () => {
    expect(Object.values(ceilings('rir_hip'))).toEqual([4.8, 4.8, 4.8, 4.8]);
  });

  it('a common-walled room’s ceiling at 4.8 m, not the gable’s mean height', () => {
    expect(ceilings('rir_gable')).toEqual({ 'Roof 1 Wall (S) slope over ceiling': 4.8, 'Roof 1 Wall (N) slope over ceiling': 4.8 });
  });

  it('set in: the voids at the storey’s ceiling, 2.4 m, and the flat ceiling at 4.8 m', () => {
    expect(ceilings('rir_setin')).toEqual({
      'Roof 1 Wall (S) void slope': 2.4,
      'Roof 1 Wall (S) slope over ceiling': 4.8,
      'Roof 1 Wall (N) void slope': 2.4,
      'Roof 1 Wall (N) slope over ceiling': 4.8,
    });
  });

  it('a mansard loft: every slope over the storey’s ceiling, 2.4 m', () => {
    expect(new Set(Object.values(ceilings('mansard')))).toEqual(new Set([2.4]));
  });
});

// Values three's ShapeUtils.triangulateShape gave before the ear clipping replaced it: a roof
// part's saved `at` keeps its wing.
describe('pointInsidePolygon', () => {
  it('an L-shaped plan, whose centroid is in the notch: the largest triangle’s centroid', () => {
    const L = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 2 }, { x: 2, y: 2 }, { x: 2, y: 10 }, { x: 0, y: 10 }];
    expect(pointInsidePolygon(L)).toEqual({ x: 0.6666666666666666, y: 6.666666666666667 });
  });

  it('a U-shaped plan with equal triangles: the one three chose', () => {
    const U = [{ x: 0, y: 0 }, { x: 11.5, y: 0 }, { x: 11.5, y: 10.2 }, { x: 9.2, y: 10.2 }, { x: 9.2, y: 1.8 },
      { x: 2.3, y: 1.8 }, { x: 2.3, y: 10.2 }, { x: 0, y: 10.2 }];
    expect(pointInsidePolygon(U)).toEqual({ x: 10.733333333333334, y: 6.8 });
  });
});
