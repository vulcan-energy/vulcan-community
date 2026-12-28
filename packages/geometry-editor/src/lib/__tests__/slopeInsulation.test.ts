// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The insulation a fitted roof's slopes keep when the assessor changes its Use (`slopesForUse`), and the open fix for a
// model an earlier editor saved with a loft's fields on heated slopes. The notices are read where the editor shows them.
// The converter's side, on the same steps: apps/cli roofUseInsulation.test.ts.

import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { CURRENT_VULCAN_WRITER, withWriterRow } from '../../geometry/io/openFixes';
import { unavailableGeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';
import { createGeometryStore } from '../../stores/geometryStore';
import { getHemieBundle } from '../hemieBundles';
import { drawRoofPart, roofParameters, type RoofParameters } from '../roofPart';
import { currentUndoToast, showNotice, undoOfferedChange } from '../undoToast';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();

const ROOM: Partial<RoofParameters> = { use: 'room', maxCeilingHeight: 2.1, kneeWallHeight: 1.1 };
const VAULTED: Partial<RoofParameters> = { use: 'vaulted' };
const LOFT: Partial<RoofParameters> = { use: undefined };
type Values = Record<string, unknown>;

/** A model of an existing building on HEM:EPC, or of a new one. */
const model = (existing = true) => createGeometryStore({ defaultDefaultsPath: null, schemaPort: { ...unavailableGeometrySchemaPort, targetRules: () => ({ constructionBands: existing }) } as never });

/** An 8 x 5 m storey under a gable roof with a loft, and the Fabric default's loft insulation location. */
const loft = (fabricLocation?: string, p: Partial<RoofParameters> = {}, existing = true) => {
  const store = model(existing);
  store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
  const zoneId = store.getState().zones[0]!.id;
  const ring = [['Front', 0, 0], ['East', 8, 0], ['Rear', 8, 5], ['West', 0, 5]] as const;
  store.getState().addElements(ring.map(([name, x, y], i) => {
    const [, bx, by] = ring[(i + 1) % 4]!;
    return { name, type: 'BuildingElementOpaque', zoneId, parent_element: null, coordinates: [{ x, y, z: 0 }, { x: bx, y: by, z: 0 }],
      width: Math.hypot(bx - x, by - y), height: 2.5, area: 1, pitch: 90, orientation360: [180, 90, 0, 270][i], base_height: 0 };
  }) as never);
  if (fabricLocation) {
    store.setState({ complianceSettings: { ...store.getState().complianceSettings,
      hemieSettings: { HEMIE_construction_unheated_pitched_roof: JSON.stringify({ insulation_location: fabricLocation }) } } });
  }
  const drawn = drawRoofPart(store.getState(), { level: 0, at: { x: 4, y: 2.5 }, edges: { East: 'gable', West: 'gable' }, ...p });
  if ('problem' in drawn) throw new Error(drawn.problem);
  const slopes = () => Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.role.startsWith('slope:'));
  const anchor = () => Object.values(store.getState().elementsById).find((e) => getHemieBundle(e)?.parameters)!;
  return {
    store, slopes,
    /** Types values on slopes, as the Parts row writes them: the same on each, or by slope. */
    type: (values: Values | ((i: number) => Values)) => store.getState().updateElementsBulk(Object.fromEntries(slopes().map((m, i) => [m.id,
      { extra_json: { ...m.extra_json, ...(typeof values === 'function' ? values(i) : values) } }]))),
    /** Sets the roof's fields, and gives the notice the editor shows, less its lines on the fabric of new walls and slopes (`newMemberNotes`). */
    set: (next: Partial<RoofParameters>, all = false): string => {
      showNotice('');
      const redrawn = drawRoofPart(store.getState(), { ...roofParameters(anchor())!, ...next }, anchor());
      if ('problem' in redrawn) throw new Error(redrawn.problem);
      const shown = currentUndoToast()?.message ?? '';
      return all ? shown : shown.split(/ (?=Roof 1: )/).filter((line) => !line.startsWith('Roof 1: the new ')).join(' ');
    },
  };
};
/** What each slope holds of its insulation. */
const held = (slopes: Element[]) => slopes.map((m) => Object.fromEntries(Object.entries(m.extra_json ?? {}).filter(([key]) => key !== 'hemie_bundle' && !key.startsWith('_'))));
const both = (values: Values) => [values, values];
/** A heated slope's insulation is in the slope: the one location it states. */
const RAFTERS = { insulation_location: 'at_rafters' };
const MOVED = 'Roof 1: the insulation location of the slopes changed from At joists to At rafters, because the insulation of a heated slope is in the slope.';

describe('a loft made a room in the roof', () => {
  it('a typed location at the joists is at the rafters now and its thickness goes, and the notice gives both values', () => {
    const { slopes, type, set } = loft();
    type({ insulation_location: 'at_joists', insulation_thickness: 150, age_band: 'D' });
    expect(set(ROOM)).toBe(`${MOVED} Roof 1: the loft insulation set on the slopes (insulation thickness 150 mm) is left out, because it was the insulation of the loft. Set the insulation of the slopes.`);
    expect(held(slopes())).toEqual(both({ ...RAFTERS, age_band: 'D' }));
  });

  it('insulation at the rafters stays whole, and nothing is said', () => {
    const { slopes, type, set } = loft('at_joists');
    const values = { insulation_location: 'at_rafters', insulation_thickness: 150, insulation_thermal_conductivity: 0.03, rafter_depth: 200 };
    type(values);
    expect(set(ROOM)).toBe('');
    expect(held(slopes())).toEqual(both(values));
    expect(set(LOFT)).toBe('');
    expect(held(slopes())).toEqual(both(values));
  });

  it.each([['at_joists', true], ['unknown', true], [undefined, true], ['at_rafters', false]])('a typed thickness takes its location from the Fabric default (%s)', (location, goes) => {
    const { slopes, type, set } = loft(location);
    type({ insulation_thickness: 150 });
    expect(set(ROOM)).toBe(goes ? 'Roof 1: the loft insulation set on the slopes (insulation thickness 150 mm) is left out, because it was the insulation of the loft. Set the insulation of the slopes.' : '');
    expect(held(slopes())).toEqual(both(goes ? {} : { insulation_thickness: 150 }));
  });

  it('slopes insulated in different places: the one at the rafters keeps its thickness, and the notice names each', () => {
    const { slopes, type, set } = loft();
    type((i) => ({ insulation_location: i ? 'at_rafters' : 'at_joists', insulation_thickness: i ? 120 : 150, joist_depth: 100 }));
    const [first] = slopes().map((m) => m.name);
    expect(set(ROOM)).toBe(`Roof 1: the insulation location of the slope changed from At joists on ${first} to At rafters, because the insulation of a heated slope is in the slope. Roof 1: the loft insulation set on the slopes (insulation thickness 150 mm on ${first}, joist depth 100 mm) is left out, because it was the insulation of the loft. Set the insulation of the slopes.`);
    expect(held(slopes())).toEqual([RAFTERS, { ...RAFTERS, insulation_thickness: 120 }]);
  });

  it('a joist depth, ceiling thickness and air gap resistance are details, not insulation, and go, each named', () => {
    const { slopes, type, set } = loft('at_rafters');
    type({ joist_depth: 100, ceiling_thickness: 15, air_gap_thermal_resistance: 0.2 });
    expect(set(ROOM)).toBe('Roof 1: the loft details set on the slopes (ceiling thickness 15 mm, joist depth 100 mm, air gap thermal resistance 0.2 m²·K/W) are left out, because a heated roof does not use them.');
    expect(held(slopes())).toEqual(both({}));
  });

  it('slopes with different values each have their value and name in the notice; one slope is one slope', () => {
    const differ = loft('at_joists');
    differ.type((i) => ({ insulation_thickness: 150 + 50 * i }));
    const [first, second] = differ.slopes().map((m) => m.name);
    expect(differ.set(ROOM)).toContain(`on the slopes (insulation thickness 150 mm on ${first} and 200 mm on ${second}) is left out`);
    const one = loft('at_joists');
    one.type((i): Values => (i ? {} : { insulation_thickness: 150 }));
    const [held1] = one.slopes().map((m) => m.name);
    expect(one.set(ROOM)).toContain(`set on the slope (insulation thickness 150 mm on ${held1}) is left out, because it was the insulation of the loft. Set the insulation of the slope.`);
  });

  it('a U-value typed for the loft stays, and the notice asks for the one of the slopes in place of their insulation', () => {
    const { slopes, type, set } = loft('at_joists');
    type({ u_value: 0.16, insulation_location: 'at_joists', insulation_thickness: 150 });
    expect(set(ROOM)).toBe(`${MOVED} Roof 1: the loft insulation set on the slopes (insulation thickness 150 mm) is left out, because it was the insulation of the loft. Roof 1: the slopes keep the U-value 0.16 W/m²·K that you set for the loft. Enter the U-value of the slopes.`);
    expect(held(slopes())).toEqual(both({ ...RAFTERS, u_value: 0.16 }));
    // The same Use again says nothing.
    expect(set({ pitchChoice: 40 })).toBe('');
  });

  it('a U-value that differs by slope names each slope', () => {
    const { slopes, type, set } = loft('at_joists');
    type((i) => ({ u_value: i ? 0.2 : 0.16 }));
    const [first, second] = slopes().map((m) => m.name);
    expect(set(VAULTED)).toBe(`Roof 1: the slopes keep the U-value 0.16 W/m²·K on ${first} and 0.2 W/m²·K on ${second} that you set for the loft. Enter the U-value of the slopes.`);
  });

  it('layers made for the loft stay, and the notice asks for those of the slopes', () => {
    const { slopes, type, set } = loft('at_joists');
    const layers = { vulcan_assembly_v1: { schemaVersion: 1, assemblyId: 'a', appliedAt: 't', thermalResistanceConstruction_m2K_W: 4 } };
    type(layers);
    expect(set(ROOM)).toBe('Roof 1: the slopes keep the layers that you set for the loft. Enter the layers of the slopes.');
    expect(held(slopes())).toEqual(both(layers));
  });

  it.each([['its own location', undefined, { insulation_location: 'at_rafters' }], ['the Fabric default', 'at_rafters', {}]])('a U-value of a loft insulated at the rafters, by %s, is the slopes\' own: nothing is said', (_, location, values) => {
    const { type, set } = loft(location);
    type({ u_value: 0.16, ...values });
    expect(set(ROOM)).toBe('');
  });

  it('a new building has no insulation field to set, so the notice asks for the U-value', () => {
    const { type, set } = loft('at_joists', {}, false);
    type({ insulation_location: 'at_joists', insulation_thickness: 150 });
    expect(set(ROOM)).toMatch(/insulation of the loft\. Enter the U-value of the slopes\.$/);
  });

  it('a shorter room says that the new slopes over the loft use the Fabric default', () => {
    const { type, set } = loft();
    type({ insulation_location: 'at_joists', insulation_thickness: 150 });
    expect(set({ ...ROOM, roomLength: 4 }, true)).toContain('Roof 1: the new slopes over the loft use the Fabric default. Set their insulation.');
  });

  it('Undo gives the loft its values back', () => {
    const { store, slopes, type, set } = loft();
    const values = { insulation_location: 'at_joists', insulation_thickness: 150 };
    type(values);
    store.getState().saveToHistory('typed');
    set(ROOM);
    store.getState().undo();
    expect(held(slopes())).toEqual(both(values));
  });
});

it('a loft made a vaulted ceiling asks for the U-value its slopes take', () => {
  const { slopes, type, set } = loft();
  type({ insulation_location: 'at_joists', insulation_thickness: 150 });
  expect(set(VAULTED)).toBe(`${MOVED} Roof 1: the loft insulation set on the slopes (insulation thickness 150 mm) is left out, because it was the insulation of the loft. Enter the U-value of the slopes.`);
  expect(held(slopes())).toEqual(both(RAFTERS));
});

it.each([
  ['a loft', ROOM, LOFT, 'loft', 'heated slopes'], ['a loft', VAULTED, LOFT, 'loft', 'heated slopes'],
  ['a flat roof', ROOM, { use: undefined, flat: true } as Partial<RoofParameters>, 'flat roof', 'heated slopes'],
])('a U-value of heated slopes stays when they become %s (%o), and the notice asks for its own', (_, use, next, now, was) => {
  const { slopes, type, set } = loft('unknown', use);
  type({ u_value: 0.2 });
  expect(set(next)).toBe(`Roof 1: the ${now} keeps the U-value 0.2 W/m²·K that you set for the ${was}. Enter the U-value of the ${now}.`);
  expect(held(slopes())[0]).toEqual({ u_value: 0.2 });
});

it('a flat roof made a room: its insulation goes, and its location is at the rafters', () => {
  const { slopes, type, set } = loft(undefined, { flat: true });
  type({ insulation_location: 'above_joists', insulation_thickness: 100 });
  expect(set({ ...ROOM, flat: undefined })).toBe('Roof 1: the insulation location of the slopes changed from Above joists (warm roof) to At rafters, because the insulation of a heated slope is in the slope. Roof 1: the flat roof insulation set on the slopes (insulation thickness 100 mm) is left out, because it was the insulation of the flat roof. Set the insulation of the slopes.');
  expect(held(slopes())).toEqual(both(RAFTERS));
});

describe('a room in the roof made a loft', () => {
  it.each([ROOM, VAULTED])('a thickness on its slopes is at the rafters, and the notice says so (%o)', (use) => {
    const { slopes, type, set } = loft('at_joists', use);
    type({ insulation_thickness: 100 });
    expect(set(LOFT)).toBe('Roof 1: the insulation location of the slopes is now At rafters, because their insulation is in the slopes.');
    expect(held(slopes())).toEqual(both({ insulation_location: 'at_rafters', insulation_thickness: 100 }));
    // And back: both stay.
    expect(set(use)).toBe('');
    expect(held(slopes())).toEqual(both({ insulation_location: 'at_rafters', insulation_thickness: 100 }));
  });

  it('the internal finish of its slopes goes, and the notice gives it', () => {
    const { slopes, type, set } = loft('at_joists', ROOM);
    type({ internal_finish_thickness: 15 });
    expect(set(LOFT)).toBe('Roof 1: the details set on the slopes (internal finish thickness 15 mm) are left out, because a loft does not use them.');
    expect(held(slopes())).toEqual(both({}));
  });

  /** A loft made a room 4 m long, with `values` typed on the slopes over the loft beside it. */
  const shorter = (values: Values | ((i: number) => Values)) => {
    const roof = loft();
    roof.type({ insulation_location: 'at_joists', insulation_thickness: 150 });
    roof.set({ ...ROOM, roomLength: 4 });
    const over = Object.values(roof.store.getState().elementsById).filter((e) => getHemieBundle(e)?.role.startsWith('loft:'));
    expect(over.length).toBeGreaterThan(1);
    roof.store.getState().updateElementsBulk(Object.fromEntries(over.map((m, i) => [m.id, { extra_json: { ...m.extra_json, ...(typeof values === 'function' ? values(i) : values) } }])));
    return { ...roof, over: over.map((m) => m.name) };
  };
  const AT_JOISTS = { insulation_location: 'at_joists', insulation_thickness: 200 };

  it('the slopes take what the slopes over the loft agree on, and the notice gives it', () => {
    const { slopes, set } = shorter(AT_JOISTS);
    expect(set({ ...LOFT, roomLength: undefined })).toBe('Roof 1: the slopes take the insulation that you set over the loft (insulation location At joists, insulation thickness 200 mm).');
    expect(held(slopes())).toEqual(both(AT_JOISTS));
  });

  it.each([ROOM, VAULTED])('at the rafters with no thickness was true of the heated slopes only: a loft does not keep it, and the notice asks for its insulation (%o)', (use) => {
    const { slopes, type, set } = loft('unknown');
    type({ insulation_location: 'at_joists', insulation_thickness: 150 });
    set(use);
    expect(set(LOFT)).toBe('Roof 1: the insulation location of the slopes (At rafters) is left out, because it was for the heated slopes. Set the insulation of the slopes.');
    expect(held(slopes())).toEqual(both({}));
    // With a U-value, only that is to enter.
    type({ insulation_location: 'at_joists' });
    set(use);
    type({ u_value: 0.2 });
    expect(set(LOFT)).toBe('Roof 1: the insulation location of the slopes (At rafters) is left out, because it was for the heated slopes. Roof 1: the loft keeps the U-value 0.2 W/m²·K that you set for the heated slopes. Enter the U-value of the loft.');
    expect(held(slopes())).toEqual(both({ u_value: 0.2 }));
  });

  it('slopes over the loft that differ go, each value with its slope, and the notice asks for the slopes\' insulation', () => {
    const { slopes, set, over } = shorter((i) => ({ ...AT_JOISTS, insulation_thickness: i ? 250 : 200 }));
    const line = set({ ...LOFT, roomLength: undefined });
    expect(line).toContain(`Roof 1: the insulation set over the loft (insulation location At joists, insulation thickness 200 mm on ${over[0]} and 250 mm on ${over.slice(1).join(', ')}) is left out, because its slopes were not the same. Set the insulation of the slopes.`);
    expect(held(slopes())).toEqual(both({}));
  });

  it('slopes with insulation of their own keep it, and the notice names what goes', () => {
    const { slopes, type, set } = shorter(AT_JOISTS);
    type({ insulation_thickness: 100 });
    expect(set({ ...LOFT, roomLength: undefined })).toContain('Roof 1: the insulation set over the loft (insulation location At joists, insulation thickness 200 mm) is left out, because the slopes keep their own insulation.');
    expect(held(slopes())).toEqual(both({ insulation_location: 'at_rafters', insulation_thickness: 100 }));
  });

  it.each([['a vaulted ceiling', VAULTED, 'Enter the U-value of the slopes.'], ['a flat roof', { use: undefined, flat: true } as Partial<RoofParameters>, 'Set the insulation of the flat roof.']])('a room made %s has no loft now: what was set over it goes, with its values', (_, use, fix) => {
    const { slopes, set } = shorter(AT_JOISTS);
    const own = use.flat ? 'Roof 1: the insulation set on the slopes (insulation location At rafters) is left out, because it was the insulation of the slopes. ' : '';
    expect(set({ ...use, roomLength: undefined })).toBe(`${own}Roof 1: the insulation set over the loft (insulation location At joists, insulation thickness 200 mm) is left out, because the roof has no loft now. ${fix}`);
    // At the rafters is no place of a flat roof.
    expect(held(slopes())).toEqual(use.flat ? [{}] : both(RAFTERS));
  });

  it('slopes with no insulation of their own take the Fabric default, with no notice', () => {
    const { slopes, set } = loft('at_joists', ROOM);
    expect(set(LOFT)).toBe('');
    expect(held(slopes())).toEqual(both({}));
  });
});

it.each([['room', ROOM], ['vaulted ceiling', VAULTED]])('a %s made a flat roof: the insulation was the slopes\', so it goes with its value', (_, use) => {
  const { slopes, type, set } = loft(undefined, use);
  type({ insulation_thickness: 150, internal_finish_thickness: 15 });
  expect(set({ use: undefined, flat: true })).toMatch(/^Roof 1: the insulation set on the slopes \(insulation thickness 150 mm, internal finish thickness 15 mm\) is left out, because it was the insulation of the slopes\. Set the insulation of the flat roof\.$/);
  expect(held(slopes()).every((values) => Object.keys(values).length === 0)).toBe(true);
});

it('a loft made a flat roof: the joists stay, and what a flat roof has no place for goes', () => {
  const joists = loft();
  joists.type({ insulation_location: 'at_joists', insulation_thickness: 150 });
  expect(joists.set({ flat: true })).toBe('');
  expect(held(joists.slopes())[0]).toEqual({ insulation_location: 'at_joists', insulation_thickness: 150 });
  const rafters = loft();
  rafters.type({ insulation_location: 'at_rafters', insulation_thickness: 150, rafter_depth: 100 });
  expect(rafters.set({ flat: true })).toBe('Roof 1: the loft insulation set on the slopes (insulation location At rafters, insulation thickness 150 mm, rafter depth 100 mm) is left out, because a flat roof does not use it. Set the insulation of the flat roof.');
  expect(held(rafters.slopes())[0]).toEqual({});
});

describe('"Unheated pitched roof" changed on a slope', () => {
  /** The choice, as the element's panel and the panel of several elements write it. */
  const choose = (roof: ReturnType<typeof loft>, unheated: boolean, ids = roof.slopes().map((m) => m.id)) => {
    showNotice('');
    roof.store.getState().saveToHistory('typed');
    if (ids.length === 1) roof.store.getState().updateElement(ids[0]!, { is_unheated_pitched_roof: unheated } as Partial<Element>);
    else roof.store.getState().updateElementsBulk(Object.fromEntries(ids.map((id) => [id, { is_unheated_pitched_roof: unheated } as Partial<Element>])));
    return currentUndoToast()?.message ?? '';
  };
  const JOISTS = { insulation_location: 'at_joists', insulation_thickness: 150, joist_depth: 100 };

  it('No takes the loft\'s fields off with their values, in the same step as the choice', () => {
    const roof = loft('unknown');
    roof.type(JOISTS);
    const [slope] = roof.slopes();
    expect(choose(roof, false, [slope!.id])).toBe(`${slope!.name}: the insulation location of the slope changed from At joists to At rafters, because the insulation of a heated slope is in the slope. ${slope!.name}: the loft insulation set on the slope (insulation thickness 150 mm, joist depth 100 mm) is left out, because it was the insulation of the loft. Enter the U-value of the slope.`);
    expect(held(roof.slopes())).toEqual([RAFTERS, JOISTS]);
    expect(undoOfferedChange()).toBe(true);
    expect(held(roof.slopes())).toEqual(both(JOISTS));
    expect(roof.slopes().every((m) => (m as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof)).toBe(true);
  });

  it('No on several slopes of a roof is one notice for the roof', () => {
    const roof = loft('unknown');
    roof.type(JOISTS);
    expect(choose(roof, false)).toBe(`${MOVED} Roof 1: the loft insulation set on the slopes (insulation thickness 150 mm, joist depth 100 mm) is left out, because it was the insulation of the loft. Enter the U-value of the slopes.`);
    expect(held(roof.slopes())).toEqual(both(RAFTERS));
  });

  it('a U-value typed for the loft stays, with the line that asks for the slope\'s', () => {
    const roof = loft('at_joists');
    roof.type({ u_value: 0.16 });
    expect(choose(roof, false)).toBe('Roof 1: the slopes keep the U-value 0.16 W/m²·K that you set for the loft. Enter the U-value of the slopes.');
    expect(held(roof.slopes())).toEqual(both({ u_value: 0.16 }));
  });

  it('Yes puts the slope\'s insulation at the rafters', () => {
    const roof = loft('at_joists', VAULTED);
    roof.type({ insulation_thickness: 100 });
    expect(choose(roof, true)).toBe('Roof 1: the insulation location of the slopes is now At rafters, because their insulation is in the slopes.');
    expect(held(roof.slopes())).toEqual(both({ insulation_location: 'at_rafters', insulation_thickness: 100 }));
  });

  it.each([['one slope', 1], ['several slopes', 2]])('%s at the rafters made heated keeps every value, and nothing is said', (_, n) => {
    for (const values of [{}, { u_value: 0.3 }, { insulation_thickness: 150 }]) {
      const roof = loft('unknown');
      roof.type({ ...RAFTERS, ...values });
      expect(choose(roof, false, roof.slopes().slice(0, n).map((m) => m.id))).toBe('');
      expect(held(roof.slopes())).toEqual(both({ ...RAFTERS, ...values }));
    }
  });

  it('slopes set to No before the walls of their room are drawn hold what both take, so the walls change nothing', () => {
    const roof = loft('unknown');
    roof.type({ ...RAFTERS, insulation_thickness: 150 });
    choose(roof, false);
    const typed = held(roof.slopes());
    roof.store.getState().addElements([{ type: 'BuildingElementOpaque', name: 'Attic wall', pitch: 90, height: 1, width: 5, zoneId: roof.store.getState().zones[0]!.id,
      coordinates: [{ x: 0, y: 0, z: 1 }, { x: 0, y: 5, z: 1 }] } as never]);
    expect(held(roof.slopes())).toEqual(typed);
  });

  it('a slope with nothing to change says nothing, and no other edit does', () => {
    const roof = loft('at_joists');
    expect(choose(roof, false)).toBe('');
    const other = loft('at_joists');
    other.type(JOISTS);
    showNotice('');
    other.store.getState().updateElement(other.slopes()[0]!.id, { pitch: 41 } as Partial<Element>);
    expect(currentUndoToast()?.message).toBe('');
    expect(held(other.slopes())).toEqual(both(JOISTS));
  });
});

it.each([LOFT, ROOM, VAULTED])('a redraw with the same Use keeps every typed value and says nothing (%o)', (use) => {
  const { slopes, type, set } = loft('at_joists', use);
  const values = { insulation_location: 'at_joists', insulation_thickness: 150, joist_depth: 100 };
  type(values);
  expect(set({ pitchChoice: 40 })).toBe('');
  expect(held(slopes())).toEqual(both(values));
});

describe('a model an earlier editor saved with a loft\'s fields on heated slopes', () => {
  /** The slopes as that editor left them, saved by `writer`. */
  const saved = (use: Partial<RoofParameters>, values: Values | ((i: number) => Values), fabricLocation?: string, writer = 19) => {
    const { store, type } = loft(fabricLocation, use);
    type(values);
    return withWriterRow(store.getState().generateCSV(), writer);
  };
  const open = (csv: string) => {
    const store = model();
    const { notices, upgraded } = store.getState().loadFromCSV(csv);
    return { notices, upgraded, slopes: held(Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.role.startsWith('slope:'))), csv: store.getState().generateCSV() };
  };

  it.each([['room', ROOM, 'Set the insulation of the slopes.'], ['vaulted ceiling', VAULTED, 'Enter the U-value of the slopes.']])('a %s: the open takes them off with lines for the roof, and the save opens with no notice', (_, use, fix) => {
    const line = `${MOVED}\nRoof 1: the loft insulation set on the slopes (insulation thickness 150 mm, joist depth 100 mm) is left out, because it was the insulation of the loft. ${fix}`;
    const opened = open(saved(use, { insulation_location: 'at_joists', insulation_thickness: 150, joist_depth: 100 }));
    expect(opened.notices).toEqual([`Opening the model updated 2 values. Save to keep them.\n${line}`]);
    expect(opened.upgraded).toBe(true);
    expect(opened.slopes).toEqual(both(RAFTERS));
    expect(open(opened.csv)).toMatchObject({ notices: [], upgraded: false, slopes: both(RAFTERS) });
  });

  it.each([['room', ROOM], ['vaulted ceiling', VAULTED]])('a %s not known is at the rafters; one at the rafters, or with no location, stays as saved', (_, use) => {
    const opened = open(saved(use, { insulation_location: 'unknown', u_value: 0.3 }));
    expect(opened.notices).toEqual(['Opening the model updated 1 value. Save to keep it.\nRoof 1: the insulation location of the slopes changed from Not known to At rafters, because the insulation of a heated slope is in the slope.']);
    expect(opened.slopes).toEqual(both({ ...RAFTERS, u_value: 0.3 }));
    for (const values of [{}, { u_value: 0.3 }, RAFTERS, { insulation_location: 'in_the_wall' }, { ...RAFTERS, u_value: 0.3 }, { ...RAFTERS, insulation_thickness: 150, rafter_depth: 100 }]) {
      for (const row of [undefined, 'unknown', 'at_joists']) expect(open(saved(use, values, row))).toMatchObject({ notices: [], upgraded: false, slopes: both(values) });
    }
  });

  it('a flat roof that holds a heated slope\'s details is named as a flat roof', () => {
    const { store, slopes } = loft(undefined, { flat: true });
    const [flat] = slopes();
    store.getState().updateElementsBulk({ [flat!.id]: { extra_json: { ...flat!.extra_json, internal_finish_thickness: 15 } } });
    expect(open(withWriterRow(store.getState().generateCSV(), 19)).notices.join('\n')).toContain('Roof 1: the details set on the flat roof (internal finish thickness 15 mm) are left out, because a flat roof does not use them.');
  });

  it('a version of the model put in place of the open one takes the fix too', () => {
    const csv = saved(ROOM, { insulation_location: 'at_joists' });
    const store = model();
    store.getState().loadFromCSV(csv);
    store.getState().replaceDocumentFromCsv(csv, { currentFloorId: null, floors: store.getState().floors });
    expect(store.getState().lateLoadNotice).toContain(MOVED);
  });

  it('a thickness at the rafters stays, by the slope\'s location or the Fabric default\'s', () => {
    expect(open(saved(ROOM, { insulation_location: 'at_rafters', insulation_thickness: 150, joist_depth: 100 })).slopes).toEqual(both({ ...RAFTERS, insulation_thickness: 150 }));
    expect(open(saved(ROOM, { joist_depth: 100, insulation_thickness: 150 }, 'at_rafters')).slopes).toEqual(both({ insulation_thickness: 150 }));
  });

  it('a thickness on slopes with no field of a loft stays: it can be the assessor\'s for the slope', () => {
    const values = { insulation_thickness: 150, rafter_depth: 100 };
    expect(open(saved(ROOM, values, 'at_joists'))).toMatchObject({ notices: [], upgraded: false, slopes: both(values) });
    const one = open(saved(ROOM, (i): Values => (i ? values : { ...values, insulation_location: 'at_joists' }), 'at_joists'));
    expect(one.slopes).toEqual([{ ...RAFTERS, rafter_depth: 100 }, values]);
  });

  it('slopes drawn by hand: a heated one is at the rafters, and a thatched one loses its location, by name', () => {
    const { store, slopes } = loft();
    const values = { insulation_location: 'at_joists', insulation_thickness: 150 };
    const [one, two] = slopes();
    const { hemie_bundle: _, ...plain } = one!.extra_json as Values;
    store.setState({ elementsById: { ...store.getState().elementsById,
      [one!.id]: { ...one!, name: 'Slope', is_unheated_pitched_roof: false, extra_json: { ...plain, ...values } } as Element,
      [two!.id]: { ...two!, name: 'Other', is_unheated_pitched_roof: true, extra_json: { ...plain, ...values, thatched: true, insulation_location: 'at_rafters' } } as Element } });
    const reopened = model();
    const { notices } = reopened.getState().loadFromCSV(withWriterRow(store.getState().generateCSV(), 19));
    expect(notices.join('\n')).toContain('Slope: the insulation location of the slope changed from At joists to At rafters, because the insulation of a heated slope is in the slope.');
    expect(notices.join('\n')).toContain('Other: the insulation set on the slope (insulation location At rafters) is left out, because a thatched roof does not use it.');
    const now = Object.fromEntries(Object.values(reopened.getState().elementsById).map((e) => [e.name, held([e])[0]]));
    expect([now.Slope, now.Other]).toEqual([RAFTERS, { insulation_thickness: 150, thatched: true }]);
  });

  it('a U-value stays with no line: it can be the assessor\'s own for the slope', () => {
    const opened = open(saved(ROOM, { u_value: 0.16, insulation_location: 'at_joists' }));
    expect(opened.notices.join('\n')).toContain(MOVED);
    expect(opened.notices.join('\n')).not.toContain('U-value');
    expect(opened.slopes).toEqual(both({ ...RAFTERS, u_value: 0.16 }));
  });

  it('a loft, and a file this editor saved, keep their values', () => {
    const values = { insulation_location: 'at_joists', insulation_thickness: 150, joist_depth: 100 };
    expect(open(saved(LOFT, values))).toMatchObject({ notices: [], upgraded: false, slopes: both(values) });
    expect(open(saved(ROOM, values, undefined, CURRENT_VULCAN_WRITER))).toMatchObject({ notices: [], slopes: both(values) });
  });
});
