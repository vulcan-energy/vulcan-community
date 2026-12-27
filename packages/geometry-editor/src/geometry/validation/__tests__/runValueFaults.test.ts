// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { unavailableGeometrySchemaPort } from '../../../../../geometry-editor-host/src/schemaPort';
import type { Element } from '../../types';
import { validateElementCore } from '../validateElement';
import { getElementEffectiveArea, getElementGrossArea } from '../../../lib/elementArea';
import { createGeometryStore } from '../../../stores/geometryStore';
import { roundToTwoDecimals } from '../../constants';
import { deriveWallEdgeFromRoofs } from '../../../lib/wallEdgeFromRoofs';
import { readProfiledLineFace } from '../../../lib/profileLineFace';
import { asOlderWriter } from '../../../lib/__tests__/olderWriter';

// A fault that gives HEM a value the model does not mean stops the run (an issue), or the run gets
// the right value. A warning only goes with a run whose inputs are what the model means.

const validate = (element: Element, elements: Element[]) => validateElementCore(element, {
  schemaPort: unavailableGeometrySchemaPort,
  elementsById: Object.fromEntries(elements.map((e) => [e.id, e])),
});
const messages = (items: Array<{ message: string }>) => items.map((i) => i.message);

describe('an MVHR duct with no unit', () => {
  const unit = { id: 'mv', name: 'MVHR', type: 'MechanicalVentilation', vent_type: 'MVHR', coordinates: [{ x: 1, y: 1, z: 0 }] } as unknown as Element;
  const duct = (parent: string | null) => ({
    id: 'd', name: 'Duct', type: 'MechanicalVentilationDuctwork', duct_type: 'supply', length: 2, parent_element: parent,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }],
  }) as unknown as Element;

  it('stops the run: the converter takes a duct only with the unit it names', () => {
    const orphan = duct(null);
    expect(messages(validate(orphan, [unit, orphan]).issues)).toContain('Duct (MechanicalVentilationDuctwork): Choose the MVHR unit this duct connects to.');
    const linked = duct('MVHR');
    expect(messages(validate(linked, [unit, linked]).issues).some((m) => m.includes('MVHR unit'))).toBe(false);
  });
});

describe('a cold loft ceiling elevation below 0 m', () => {
  const loft = (elevation: unknown) => ({
    id: 'r', name: 'Loft roof', type: 'BuildingElementOpaque', pitch: 35, base_height: 2.5, is_unheated_pitched_roof: true,
    width: 4, height: 3, area: 12, extra_json: { unheated_pitched_roof_ceiling_elevation: elevation },
    coordinates: [{ x: 0, y: 0, z: 1 }, { x: 4, y: 0, z: 1 }, { x: 4, y: 3, z: 1 }, { x: 0, y: 3, z: 1 }],
  }) as unknown as Element;

  it('stops the run: the readers take another value in its place', () => {
    const negative = loft(-1);
    expect(messages(validate(negative, [negative]).issues)).toContain(
      'Loft roof (BuildingElementOpaque): Ceiling / heat-loss boundary elevation is not a number of 0 m or more. Enter a new value, or clear the value to use the value Vulcan works out.',
    );
    const typed = loft(2.5);
    expect(messages(validate(typed, [typed]).issues).some((m) => m.includes('boundary elevation'))).toBe(false);
  });
});

describe('an opening above the ceiling of its wall\'s storey', () => {
  // The house's first floor stands at 2.65 m on a 3.2 m extension wall, Ext 0, under Up 2.
  const saved = readFileSync(join(
    import.meta.dirname,
    '../../../../../../crates/vulcan-model-transform/tests/fixtures/building_parts/T_vaulted_extension_saved_fhs.csv',
  ), 'utf8');
  const open = (sill: number) => {
    const row = `High window,Zone 1,BuildingElementTransparent,0.6,90,2,0.3,180,${sill},Ext 0,0.25,,,,"1.000,6.000,0.000|3.000,6.000,0.000",`;
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(saved.replace(/^(Up window,.*)$/m, `$1\n${row}`));
    const { elementsById, floors } = store.getState();
    const named = (name: string) => Object.values(elementsById).find((e) => e.name === name)!;
    return { store, named, upperWallArea: getElementEffectiveArea(named('Up 2'), elementsById, floors) };
  };

  it('stops the run: the wall over it keeps its whole area, so the window area would count twice', () => {
    const high = open(2.8);
    // Ext 0 counts only its part below the floor, and Up 2 is not netted of the window.
    expect(high.upperWallArea).toBe(open(1).upperWallArea);
    const { issues } = high.store.getState().validateElement(high.named('High window'));
    expect(messages(issues)).toContain(
      "High window (BuildingElementTransparent): This opening is above the ceiling of the storey of 'Ext 0', in F2. Put the opening in the F2 wall.",
    );
    const low = open(1);
    expect(messages(low.store.getState().validateElement(low.named('High window')).issues).some((m) => m.includes('above the ceiling'))).toBe(false);
  });
});

describe('a sloped shape whose edges cross', () => {
  const roof = (ring: Array<[number, number]>) => ({
    id: 'r', name: 'Roof', type: 'BuildingElementOpaque', pitch: 30, base_height: 2.5, width: 4, height: 4, area: 1,
    coordinates: ring.map(([x, y]) => ({ x, y, z: 1 })),
  }) as unknown as Element;

  it('stops the run when the crossing makes its area wrong: a bow-tie\'s lobes cancel', () => {
    // Two triangles of 4 m² in plan, 8 m² in all and more on the slope: the saved area is less than that.
    const bowTie = roof([[0, 0], [4, 4], [0, 4], [4, 0]]);
    expect(getElementGrossArea(bowTie)).toBeLessThan(8);
    expect(messages(validate(bowTie, [bowTie]).issues)).toContain(
      'Roof (BuildingElementOpaque): The edges of this shape cross, so its area is wrong. Move its points so that no edges cross.',
    );
  });

  it('only warns when it touches itself and keeps its area: a conservatory roof over a T', () => {
    // Two wings joined along y = -6.91, as the conservatory_roofs/t_shape_lean_to fixture holds it.
    const t = roof([[2.4, -6.16], [1.4, -6.16], [2.15, -6.91], [3.85, -6.91], [4.6, -6.16], [3.6, -6.16], [3.6, -6.91], [2.4, -6.91]]);
    const { issues, warnings } = validate(t, [t]);
    expect(messages(issues).some((m) => m.includes('edges of this shape cross'))).toBe(false);
    expect(messages(warnings).some((m) => m.includes('crosses itself'))).toBe(true);
  });
});

describe('walls on a roof under a bay roof run on over it', () => {
  it('give no footprint issue: the bay roof cuts the part they enclose', () => {
    const saved = readFileSync(join(
      import.meta.dirname,
      '../../../../../../crates/vulcan-model-transform/tests/fixtures/bay_roofs/bungalow_mono_run_on_warm.csv',
    ), 'utf8');
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(saved);
    const { elementsById, floors } = store.getState();
    const roof = Object.values(elementsById).find((e) => e.name === 'Roof 1 Wall (S) slope')!;
    expect(getElementEffectiveArea(roof, elementsById, floors)).toBeLessThan(getElementGrossArea(roof) - 4);
    const { criticalIssues, warnings } = store.getState().collectAllGeometryWarnings();
    expect([...criticalIssues, ...warnings].filter((m) => m.includes('Walls standing on'))).toEqual([]);
  });
});

describe('a wall edge fitted to a roof that changed', () => {
  // A wall 6 m long standing on a roof (On roof), fitted while the roof was at 30°; the roof is now at 35°.
  const roof = (pitch: number) => ({
    id: 'roof', name: 'Roof', zoneId: 'z', type: 'BuildingElementOpaque', pitch, orientation360: 180, base_height: 2, width: 6,
    height: roundToTwoDecimals(4 / Math.cos((pitch * Math.PI) / 180)), area: roundToTwoDecimals(24 / Math.cos((pitch * Math.PI) / 180)),
    parent_element: null, coordinates: [{ x: 0, y: -1, z: 0 }, { x: 6, y: -1, z: 0 }, { x: 6, y: 3, z: 0 }, { x: 0, y: 3, z: 0 }],
  }) as unknown as Element;
  const top = [{ t: 0, h: 5 }, { t: 1, h: 5 }];
  const floors = [{ id: 'f0', name: 'Ground', zIndex: 0, height: 5, heightUserOverride: true }];
  const plain = {
    id: 'w', name: 'Gable wall', zoneId: 'z', type: 'BuildingElementOpaque', pitch: 90, orientation360: 180, width: 6, height: 5, area: 30, base_height: 0,
    parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }],
  } as unknown as Element;
  const fitted = (pitch: number) => {
    const bottom = deriveWallEdgeFromRoofs(plain, [plain, roof(pitch)], floors as never, 0, 'bottom', top)!.profile;
    return { ...plain, extra_json: { geometry_face: { kind: 'profiled-line-face', top_profile: top, bottom_profile: bottom, bottom_mode: 'roof' } } } as Element;
  };
  const storeWith = (elements: Element[]) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 24, height: 5, volume: 120 });
    const zoneId = store.getState().zones[0]!.id;
    const placed = elements.map((e) => ({ ...e, zoneId, floorId: 'f0' }));
    store.setState({ floors: floors as never, floorIds: ['f0'], elementsById: Object.fromEntries(placed.map((e) => [e.id, e])), elementIds: placed.map((e) => e.id) } as never);
    return store;
  };
  const bottomOf = (csv: string) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = store.getState().loadFromCSV(csv);
    const wall = Object.values(store.getState().elementsById).find((e) => e.name === 'Gable wall')!;
    return { bottom: readProfiledLineFace(wall.extra_json)!.bottom_profile, notices: notices.join('\n') };
  };
  const fresh = () => deriveWallEdgeFromRoofs(plain, [plain, roof(35)], floors as never, 0, 'bottom', top)!.profile;

  it('saves the fit to the roof as it is now', () => {
    expect(fitted(30)).not.toEqual(fitted(35));
    const csv = storeWith([fitted(30), roof(35)]).getState().generateCSV({ allowUnresolvedMigration: true });
    expect(bottomOf(csv).bottom).toEqual(fresh());
  });

  it('opens a file an older Vulcan saved with the old fit fitted again, and says so', () => {
    // The save writes the current fit, so the older file is the saved text with the 30° fit put back,
    // and the wall's area, height and base as that fit gives them (14.52 m², 2.42 m, at 2.58 m).
    const csv = storeWith([fitted(35), roof(35)]).getState().generateCSV({ allowUnresolvedMigration: true });
    const cell = (profile: unknown) => JSON.stringify(profile).replace(/"/g, '""');
    const old = csv.replace(cell(fresh()), cell(readProfiledLineFace(fitted(30).extra_json)!.bottom_profile))
      .replace(/^Gable wall,Zone 1,BuildingElementOpaque,13\.8,90,6,2\.3,180,2\.7,/m, 'Gable wall,Zone 1,BuildingElementOpaque,14.52,90,6,2.42,180,2.58,');
    expect(old).toContain('14.52,90,6,2.42,180,2.58,');
    const opened = bottomOf(asOlderWriter(old));
    expect(opened.bottom).toEqual(fresh());
    expect(opened.notices).toContain('Gable wall bottom edge is now fitted to the roof, because the roof changed after the last fit');
    // Saved by this Vulcan, the same text opens with no change.
    expect(bottomOf(old).notices).not.toContain('Gable wall bottom edge');
  });
});

describe('a window in a wall fitted to a roof that the assessor changes', () => {
  // The wall stands on the roof (On roof): at 30° its bottom is at 2.58 m, at 35° at 2.7 m.
  const roof = (pitch: number) => ({
    id: 'roof', name: 'Roof', type: 'BuildingElementOpaque', pitch, orientation360: 180, base_height: 2, width: 6,
    height: roundToTwoDecimals(4 / Math.cos((pitch * Math.PI) / 180)), area: roundToTwoDecimals(24 / Math.cos((pitch * Math.PI) / 180)),
    parent_element: null, coordinates: [{ x: 0, y: -1, z: 0 }, { x: 6, y: -1, z: 0 }, { x: 6, y: 3, z: 0 }, { x: 0, y: 3, z: 0 }],
  }) as unknown as Element;
  const top = [{ t: 0, h: 5 }, { t: 1, h: 5 }];
  const floors = [{ id: 'f0', name: 'Ground', zIndex: 0, height: 5, heightUserOverride: true }];
  const plain = {
    id: 'w', name: 'Gable wall', type: 'BuildingElementOpaque', pitch: 90, orientation360: 180, width: 6, height: 5, area: 30, base_height: 0,
    parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }],
  } as unknown as Element;
  const window = {
    id: 'win', name: 'Low window', type: 'BuildingElementTransparent', pitch: 90, orientation360: 180, width: 1, height: 1, base_height: 2.62,
    frame_area_fraction: 0.25, parent_element: 'Gable wall', coordinates: [{ x: 2, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }],
  } as unknown as Element;

  it('is checked against the wall as the roof now shapes it, as the save writes it', () => {
    const bottom = deriveWallEdgeFromRoofs(plain, [plain, roof(30)], floors as never, 0, 'bottom', top)!.profile;
    const wall = { ...plain, extra_json: { geometry_face: { kind: 'profiled-line-face', top_profile: top, bottom_profile: bottom, bottom_mode: 'roof' } } } as Element;
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 24, height: 5, volume: 120 });
    const zoneId = store.getState().zones[0]!.id;
    const placed = [wall, roof(30), window].map((e) => ({ ...e, zoneId, floorId: 'f0' }));
    store.setState({ floors: floors as never, floorIds: ['f0'], elementsById: Object.fromEntries(placed.map((e) => [e.id, e])), elementIds: placed.map((e) => e.id) } as never);
    const outside = () => messages(store.getState().validateElement(store.getState().elementsById.win!).issues)
      .some((m) => m.includes('not inside the shape of wall'));
    expect(outside()).toBe(false);
    store.getState().updateElement('roof', { pitch: 35 } as Partial<Element>);
    // The wall's bottom follows the roof up to 2.7 m, above the window's sill at 2.62 m.
    expect(readProfiledLineFace(store.getState().elementsById.w!.extra_json)!.bottom_profile).toEqual([{ t: 0, h: 2.7 }, { t: 1, h: 2.7 }]);
    expect(outside()).toBe(true);
  });
});
