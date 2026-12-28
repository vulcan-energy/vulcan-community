// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { sharedRoofPlanes } from '../hemieFabric';
import { offeredMethods, statedMethod, switchMethod, TANK_METHOD_GROUPS } from '../inputMethods';
import { bandOnlyFields, hemieWallFieldPlacement, hemieWallMoreLabels, inferThermalEntry, inferThermalMethod, switchClears, thermalEntries, thermalEntrySwitchPatch, thermalMethodElementType, thermalMethods, thermalMethodSwitchPatch } from '../thermalMethod';

const line = [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }];
const el = (fields: Record<string, unknown>) => ({ id: 'e', name: 'E', zoneId: 'z', coordinates: line, ...fields }) as unknown as Element;
const wall = (extra: Record<string, unknown>) => el({ type: 'BuildingElementOpaque', pitch: 90, extra_json: extra });
const assembly = { vulcan_assembly_v1: { schemaVersion: 1, assemblyId: 'a', appliedAt: 't', thermalResistanceConstruction_m2K_W: 4 } };

it('offers the methods each target takes', () => {
  expect(thermalMethods('BuildingElementOpaque', true).map((m) => m.label)).toEqual(['Age band', 'Layers', 'U-value']);
  expect(thermalMethods('BuildingElementAdjacentUnconditionedSpace_Simple', true).map((m) => m.label)).toEqual(['Age band', 'Layers', 'U-value']);
  // A ground floor's Layers method is labelled as on every other element.
  expect(thermalMethods('BuildingElementGround', true).map((m) => m.label)).toEqual(['Age band', 'Layers', 'U-value']);
  expect(thermalMethods('BuildingElementOpaque', false).map((m) => m.label)).toEqual(['U-value', 'Layers']);
  expect(thermalMethods('BuildingElementGround', false).map((m) => m.label)).toEqual(['U-value', 'Layers']);
  expect(thermalMethods('BuildingElementTransparent', true).map((m) => m.label)).toEqual(['Glazing description', 'U and g']);
  expect(thermalMethods('BuildingElementTransparent', false)).toEqual([]);
  // An existing building's party wall takes only its cavity and lining: no U-value or layers, so no choice.
  expect(thermalMethods('BuildingElementPartyWall', true)).toEqual([]);
  expect(thermalMethodElementType('BuildingElementPartyWall', true)).toBe(false);
  expect(thermalMethodElementType('BuildingElementPartyWall', false)).toBe(true);
  expect(thermalMethods('BuildingElementPartyWall', false).map((m) => m.label)).toEqual(['U-value', 'Layers']);
  // No calculated U-value (incomplete drawing): an existing building's floor offers no calculation.
  expect(thermalMethods('BuildingElementGround', true, false).map((m) => m.value)).toEqual(['band', 'u_value']);
});

it('opens on the method the stored values state; a U-value wins over a band', () => {
  expect(inferThermalMethod(wall({ age_band: 'D' }), true)).toBe('band');
  expect(inferThermalMethod(wall({ age_band: 'D', u_value: 0.3 }), true)).toBe('u_value');
  expect(inferThermalMethod(wall({ ...assembly, u_value: 0.2 }), true)).toBe('calculation');
  expect(inferThermalMethod(wall({}), false)).toBe('u_value');
  const ground = (extra: Record<string, unknown>) => el({ type: 'BuildingElementGround', extra_json: extra });
  // The converter takes a stated U-value over the calculation: it is the calculation's only while it matches.
  expect(inferThermalMethod(ground({}), false)).toBe('calculation');
  expect(inferThermalMethod(ground({ u_value: 0.2 }), false)).toBe('u_value');
  expect(inferThermalMethod(ground({ u_value: 0.2 }), false, 0.2001)).toBe('calculation');
  expect(inferThermalMethod(ground({ u_value: 2 }), false, 0.2001)).toBe('u_value');
  expect(inferThermalMethod(ground({ u_value: 0.2, _ground_u_value_manual: true }), false, 0.2)).toBe('u_value');
  expect(inferThermalMethod(ground({ ...assembly, u_value: 2, _ground_u_value_manual: true }), false, 0.2)).toBe('u_value');
  expect(inferThermalMethod(ground(assembly), false, 0.2)).toBe('calculation');
  // A U-value typed over layers set aside is what the run takes.
  expect(inferThermalMethod(wall({ u_value: 0.2, _vulcan_assembly_v1_overridden: assembly.vulcan_assembly_v1 }), false)).toBe('u_value');
  expect(inferThermalMethod(ground({ u_value: 0.2 }), true, 0.2001)).toBe('calculation');
  expect(inferThermalMethod(ground({ u_value: 0.5 }), true, 0.2)).toBe('u_value');
  expect(inferThermalMethod(ground({}), true)).toBe('band');
});

it('clears the old method only, in one patch', () => {
  // A wall's band and type give its heat capacity, so a U-value keeps them.
  expect(bandOnlyFields('external_wall')).toEqual([]);
  expect(bandOnlyFields('window')).toEqual(['age_band', 'glazing_gap']);
  expect(bandOnlyFields('flat_roof')).toEqual(['insulation_thickness', 'ceiling_thickness', 'ceiling_thermal_conductivity', 'joist_depth',
    'percentage_area_of_timber_joists', 'insulation_thermal_conductivity']);
  expect(bandOnlyFields('suspended_floor')).toEqual(['age_band', 'insulation_location', 'insulation_thickness', 'insulation_type', 'insulation_thermal_conductivity']);
  expect(thermalMethodSwitchPatch(wall({ age_band: 'D', wall_construction_type: 'cavity' }), 'band', 'u_value', { constructionBands: true, constructionType: 'external_wall' }).extra_json)
    .toEqual({ age_band: 'D', wall_construction_type: 'cavity' });
  // A wall's edited layers are the rows Layers starts from (HEMIE's, edited); a U-value replaces them.
  expect(thermalMethodSwitchPatch(wall({ age_band: 'D', wall_layers: [{ material: 'PIR', thickness_mm: 100 }] }), 'band', 'calculation', { constructionBands: true, constructionType: 'external_wall' }).extra_json)
    .toEqual({ age_band: 'D', wall_layers: [{ material: 'PIR', thickness_mm: 100 }] });
  // A U-value sets them aside, as typing over them does: the age band or Layers brings them back.
  expect(thermalMethodSwitchPatch(wall({ age_band: 'D', wall_layers: [{ material: 'PIR', thickness_mm: 100 }] }), 'band', 'u_value', { constructionBands: true, constructionType: 'external_wall' }).extra_json)
    .toEqual({ age_band: 'D', _wall_layers_overridden: [{ material: 'PIR', thickness_mm: 100 }] });
  // Under Layers the U-value is the layers' result: switching there clears the typed one.
  const typed = el({ type: 'BuildingElementOpaque', pitch: 90, extra_json: { u_value: 0.4, wall_construction_type: 'cavity' } });
  expect(thermalMethodSwitchPatch(typed, 'u_value', 'calculation', { constructionBands: true, constructionType: 'external_wall' }))
    .toEqual({ extra_json: { wall_construction_type: 'cavity' } });
  // Layers a typed U-value set aside come back.
  expect(thermalMethodSwitchPatch(wall({ u_value: 0.2, _vulcan_assembly_v1_overridden: assembly.vulcan_assembly_v1 }), 'u_value', 'calculation', { constructionBands: false }).extra_json)
    .toEqual(assembly);
  // A window with no g-value takes it from its glazing type, so the glazing type stays.
  const window = el({ type: 'BuildingElementTransparent', extra_json: { age_band: 'D', glazing_type: 'double', glazing_gap: 12, frame_material: 'wood' } });
  expect(thermalMethodSwitchPatch(window, 'band', 'u_value', { constructionBands: true, constructionType: 'window' }).extra_json)
    .toEqual({ glazing_type: 'double', frame_material: 'wood' });
  // A roof's insulation location sets its type and default mass class; its age band reaches its rooflights.
  const roof = el({ type: 'BuildingElementOpaque', pitch: 40, extra_json: { age_band: 'C', insulation_location: 'at_joists', insulation_thickness: 100 } });
  expect(thermalMethodSwitchPatch(roof, 'band', 'u_value', { constructionBands: true, constructionType: 'unheated_pitched_roof' }).extra_json)
    .toEqual({ age_band: 'C', insulation_location: 'at_joists' });
  // A door's "insulated" goes with its U-value: HEM:EPC rejects it without one.
  const insulatedDoor = el({ type: 'BuildingElementOpaque', pitch: 90, extra_json: { u_value: 1.2, is_insulated: true, colour: 'Dark' } });
  expect(thermalMethodSwitchPatch(insulatedDoor, 'u_value', 'band', { constructionBands: true, constructionType: 'external_door' }).extra_json)
    .toEqual({ colour: 'Dark' });
  const entered = el({ type: 'BuildingElementOpaque', pitch: 90, extra_json: { u_value: 0.4, areal_heat_capacity: 'Medium' } });
  expect(thermalMethodSwitchPatch(entered, 'u_value', 'band', { constructionBands: true })).toEqual({ extra_json: { areal_heat_capacity: 'Medium' } });
  // Leaving Layers sets the build-up aside, as typing over it does: Layers brings it back.
  expect(thermalMethodSwitchPatch(wall({ ...assembly, u_value: 0.2, mass_distribution_class: 'IE' }), 'calculation', 'u_value', { constructionBands: false }).extra_json)
    .toEqual({ mass_distribution_class: 'IE', _vulcan_assembly_v1_overridden: assembly.vulcan_assembly_v1 });
  // A typed U over layers set aside is already the U-value method's value: the switch keeps it, and the layers stay aside.
  expect(thermalMethodSwitchPatch(wall({ u_value: 0.2, mass_distribution_class: 'IE', _vulcan_assembly_v1_overridden: assembly.vulcan_assembly_v1 }), 'calculation', 'u_value', { constructionBands: false }).extra_json)
    .toEqual({ u_value: 0.2, mass_distribution_class: 'IE', _vulcan_assembly_v1_overridden: assembly.vulcan_assembly_v1 });
  const ground = el({ type: 'BuildingElementGround', extra_json: { u_value: 0.4, _ground_u_value_manual: true } });
  // A new build's floor calculation is the converter's: no copy of its value is stored.
  expect(thermalMethodSwitchPatch(ground, 'u_value', 'calculation', { constructionBands: false, groundComputedU: 0.21 }).extra_json).toEqual({});
  expect(thermalMethodSwitchPatch(ground, 'u_value', 'calculation', { constructionBands: true, groundComputedU: 0.21 }).extra_json).toEqual({ u_value: 0.21, _ground_u_value_manual: true });
});

it('drops the heat capacity and mass distribution a build-up wrote when its layers go, keeping values the user typed', () => {
  const built = { ...assembly.vulcan_assembly_v1, arealHeatCapacityWrittenToElement_J_m2K: 375000, massDistributionClass: 'I' };
  // On U-value or the age band, a heat capacity left by the layers would read as typed (UI_Conventions §2).
  for (const to of ['u_value', 'band'] as const) {
    expect(thermalMethodSwitchPatch(wall({ vulcan_assembly_v1: built, areal_heat_capacity: 375000, mass_distribution_class: 'I' }), 'calculation', to,
      { constructionBands: false }).extra_json).toEqual({ _vulcan_assembly_v1_overridden: built });
  }
  // The class a target stores for the layers' value goes too.
  expect(thermalMethodSwitchPatch(wall({ vulcan_assembly_v1: { ...built, arealHeatCapacityWrittenToElement_J_m2K: 110000 }, areal_heat_capacity: 'Medium' }), 'calculation', 'u_value',
    { constructionBands: false }).extra_json).toEqual({ _vulcan_assembly_v1_overridden: { ...built, arealHeatCapacityWrittenToElement_J_m2K: 110000 } });
  // A value that differs from the layers' is the user's: it stays.
  expect(thermalMethodSwitchPatch(wall({ vulcan_assembly_v1: built, areal_heat_capacity: 200000, mass_distribution_class: 'E' }), 'calculation', 'u_value',
    { constructionBands: false }).extra_json).toEqual({ areal_heat_capacity: 200000, mass_distribution_class: 'E', _vulcan_assembly_v1_overridden: built });
  // Layers set aside under a typed U stay aside; what they wrote goes.
  expect(thermalMethodSwitchPatch(wall({ u_value: 0.2, _vulcan_assembly_v1_overridden: built, areal_heat_capacity: 375000 }), 'calculation', 'u_value',
    { constructionBands: false }).extra_json).toEqual({ u_value: 0.2, _vulcan_assembly_v1_overridden: built });
});

it('rows a typed U set aside: the element is on U-value, and Layers or the age band bring the rows back', () => {
  const rows = [{ material: 'Brick', thickness_mm: 100 }];
  const aside = wall({ u_value: 0.3, wall_construction_type: 'cavity', _wall_layers_overridden: rows });
  // The run takes the typed U: it opens on U-value; Layers or the age band bring the rows back.
  expect(inferThermalMethod(aside, true)).toBe('u_value');
  for (const to of ['calculation', 'band'] as const) {
    expect(thermalMethodSwitchPatch(aside, 'u_value', to, { constructionBands: true, constructionType: 'external_wall' }).extra_json)
      .toEqual({ wall_construction_type: 'cavity', wall_layers: rows });
  }
  // On a new build HEMIE's rows mean nothing: the typed U opens on U-value.
  expect(inferThermalMethod(aside, false)).toBe('u_value');
  expect(thermalMethodSwitchPatch(aside, 'calculation', 'u_value', { constructionBands: true, constructionType: 'external_wall' }).extra_json)
    .toEqual({ u_value: 0.3, wall_construction_type: 'cavity', _wall_layers_overridden: rows });
  expect(thermalMethodSwitchPatch(aside, 'calculation', 'band', { constructionBands: true, constructionType: 'external_wall' }).extra_json)
    .toEqual({ wall_construction_type: 'cavity', wall_layers: rows });
});

it("switches a party wall's U-value inputs out with the method", () => {
  const party = el({ type: 'BuildingElementPartyWall', pitch: 90, extra_json: {
    u_value: 0.5, u_value_interpretation: 'half_construction', u_value_interpreted_value: 0.5, u_value_whole_wall: 0.25,
    thermal_resistance_construction: 0.4, construction_basis: 'half', party_wall_cavity_type: 'solid', mass_distribution_class: 'D' } });
  expect(inferThermalMethod(party, false)).toBe('u_value');
  expect(inferThermalMethod(el({ type: 'BuildingElementPartyWall', extra_json: { u_value_whole_wall: 0.25 } }), false)).toBe('u_value');
  // Switching to Layers clears the typed U-value inputs: the layers give them.
  expect(thermalMethodSwitchPatch(party, 'u_value', 'calculation', { constructionBands: false }).extra_json)
    .toEqual({ party_wall_cavity_type: 'solid', mass_distribution_class: 'D' });
  const layered = el({ type: 'BuildingElementPartyWall', extra_json: { ...assembly, u_value: 0.5, u_value_interpretation: 'half_construction', party_wall_cavity_type: 'solid' } });
  expect(inferThermalMethod(layered, false)).toBe('calculation');
  expect(thermalMethodSwitchPatch(layered, 'calculation', 'u_value', { constructionBands: false }).extra_json)
    .toEqual({ party_wall_cavity_type: 'solid', _vulcan_assembly_v1_overridden: assembly.vulcan_assembly_v1 });
});

it('keeps one cylinder size and one heat loss', () => {
  const [size, loss] = TANK_METHOD_GROUPS;
  const existing = { volume: {}, tank_volume_category: {}, external_diameter: {}, external_height: {}, daily_losses: {}, energy_efficiency_class: {}, installation_year: {} };
  expect(offeredMethods(size!, existing).map((m) => m.value)).toEqual(['category', 'volume', 'dimensions']);
  expect(offeredMethods(size!, { volume: {} })).toHaveLength(1);
  const sizes = offeredMethods(size!, existing);
  expect(statedMethod(sizes, { external_diameter: 0.5 }).value).toBe('dimensions');
  expect(statedMethod(sizes, {}, 'category').value).toBe('category');
  expect(switchMethod(sizes, 'category', { volume: 200, external_diameter: 0.5, tank_volume_category: 'Medium', daily_losses: 1.6 }))
    .toEqual({ tank_volume_category: 'Medium', daily_losses: 1.6 });
  expect(statedMethod(offeredMethods(loss!, existing), {}, 'year').value).toBe('year');
});

it('finds the planes of one roof over one building part', () => {
  const ground = (id: string, x0: number) => el({ id, type: 'BuildingElementGround', floor_type: 'Slab_no_edge_insulation',
    coordinates: [{ x: x0, y: 0, z: 0 }, { x: x0 + 4, y: 0, z: 0 }, { x: x0 + 4, y: 4, z: 0 }, { x: x0, y: 4, z: 0 }] });
  const roof = (id: string, x0: number, y0: number) => el({ id, name: id, type: 'BuildingElementOpaque', pitch: 40, is_unheated_pitched_roof: true,
    coordinates: [{ x: x0, y: y0, z: 5 }, { x: x0 + 4, y: y0, z: 5 }, { x: x0 + 4, y: y0 + 2, z: 6 }, { x: x0, y: y0 + 2, z: 6 }] });
  const elements = [ground('g1', 0), ground('g2', 10), roof('S', 0, 0), roof('N', 0, 2), roof('Ext', 10, 0), wall({}), roof('Off1', 30, 0), roof('Off2', 30, 2)];
  expect(sharedRoofPlanes(elements[2]!, elements).map((e) => e.id)).toEqual(['N']);
  expect(sharedRoofPlanes(elements[4]!, elements)).toEqual([]);
  expect(sharedRoofPlanes(elements[5]!, elements)).toEqual([]);
  // Planes over no ground floor: the part is not known, so no sharing is claimed.
  expect(sharedRoofPlanes(elements[6]!, elements)).toEqual([]);
});

it('places a wall\'s construction fields by method: under More what still counts, hidden what is not read', () => {
  const place = (method: 'band' | 'u_value' | 'calculation', extra: Record<string, unknown> = {}) => hemieWallFieldPlacement('external_wall', method, extra);
  expect(place('band')).toEqual({ more: [], hidden: [] });
  // A U-value: they give the heat capacity, so they wait under More.
  expect(place('u_value')).toEqual({ more: ['age_band', 'wall_construction_type', 'retrofit_insulation'], hidden: [] });
  expect(hemieWallMoreLabels(place('u_value'))).toEqual(['heat capacity (age band, wall type)']);
  // HEMIE's rows: they choose them.
  expect(place('calculation')).toEqual({ more: [], hidden: [] });
  // Edited rows or a build-up: the layers are the wall's.
  // Edited rows or a build-up: the layers are the wall's. Retrofit insulation is not read; the wall
  // type still sets the air leakage estimate (HEMIE's infiltration), so it waits under More.
  for (const extra of [{ wall_layers: [{ material: 'PIR', thickness_mm: 100 }] }, assembly]) {
    expect(place('calculation', extra)).toEqual({ more: ['age_band', 'wall_construction_type'], hidden: ['retrofit_insulation'] });
  }
  expect(hemieWallMoreLabels(place('calculation', assembly))).toEqual(['age band', 'wall type (air leakage)']);
  expect(hemieWallFieldPlacement('flat_roof', 'u_value', {})).toEqual({ more: [], hidden: [] });
});

it('offers one entry list: Age band, U-value, R-value, Layers; R-value only where the element takes a resistance', () => {
  expect(thermalEntries(thermalMethods('BuildingElementOpaque', true), true).map((e) => e.label)).toEqual(['Age band', 'U-value', 'R-value', 'Layers']);
  expect(thermalEntries(thermalMethods('BuildingElementOpaque', false), true).map((e) => e.label)).toEqual(['U-value', 'R-value', 'Layers']);
  expect(thermalEntries(thermalMethods('BuildingElementGround', false), false).map((e) => e.label)).toEqual(['U-value', 'Layers']);
  expect(thermalEntries(thermalMethods('BuildingElementTransparent', true), false).map((e) => e.label)).toEqual(['Glazing description', 'U and g']);
  expect(inferThermalEntry(wall({ thermal_resistance_construction: 2 }), false, true)).toBe('r_value');
  expect(inferThermalEntry(wall({ thermal_resistance_construction: 2, u_value: 0.3 }), false, true)).toBe('u_value');
  expect(inferThermalEntry(wall({ thermal_resistance_construction: 2 }), false, false)).toBe('u_value');
});

it('sets a build-up aside when the switch leaves Layers, names what a switch clears, and brings the build-up back on Layers', () => {
  const layered = wall({ ...assembly, age_band: 'D' });
  for (const to of ['u_value', 'r_value', 'band'] as const) {
    const patch = thermalEntrySwitchPatch(layered, 'calculation', to, { constructionBands: true, constructionType: 'external_wall' });
    expect(patch.extra_json).toEqual({ age_band: 'D', _vulcan_assembly_v1_overridden: assembly.vulcan_assembly_v1 });
    expect(switchClears(layered, patch)).toEqual([]);
    // Set aside and not sent, the build-up gives no U-value: the element is on the method the run takes.
    const after = { ...layered, extra_json: patch.extra_json } as Element;
    expect(inferThermalMethod(after, true)).toBe('band');
    expect(inferThermalMethod(after, false)).toBe('u_value');
    expect(thermalEntrySwitchPatch(after, to, 'calculation', { constructionBands: true, constructionType: 'external_wall' }).extra_json)
      .toEqual({ ...assembly, age_band: 'D' });
  }
  // Between U-value and R-value the value in the other unit goes, and the control says so.
  const typed = wall({ u_value: 0.3 });
  const toR = thermalEntrySwitchPatch(typed, 'u_value', 'r_value', { constructionBands: false });
  expect(toR.extra_json).toEqual({});
  expect(switchClears(typed, toR)).toEqual(['u_value']);
});

it('keeps a set-aside build-up on every switch but to Layers, which brings it back; the hint names only what goes', () => {
  const aside = wall({ u_value: 0.3, age_band: 'D', _vulcan_assembly_v1_overridden: assembly.vulcan_assembly_v1 });
  const toBand = thermalEntrySwitchPatch(aside, 'u_value', 'band', { constructionBands: true, constructionType: 'external_wall' });
  expect(toBand.extra_json).toEqual({ age_band: 'D', _vulcan_assembly_v1_overridden: assembly.vulcan_assembly_v1 });
  expect(switchClears(aside, toBand)).toEqual(['u_value']);
  // Other layers replace what the old ones wrote: a wall's mass distribution under a typed U-value, a floor's resistance.
  const [old, other] = [{ massDistributionClass: 'I: internal', thermalResistanceConstruction_m2K_W: 2 }, { vulcan_assembly_v1: {}, mass_distribution_class: 'E: external', thermal_resistance_floor_construction: 3 }];
  expect(switchClears({ extra_json: { u_value: 0.3, mass_distribution_class: 'I: internal', _vulcan_assembly_v1_overridden: old } } as never, { extra_json: other } as never)).toEqual(['u_value']);
  expect(switchClears({ extra_json: { vulcan_assembly_v1: old, thermal_resistance_floor_construction: 2 } } as never, { extra_json: other } as never, 'vulcan_assembly_v1')).toEqual([]);
  const onBand = { ...aside, extra_json: toBand.extra_json } as Element;
  expect(thermalEntrySwitchPatch(onBand, 'band', 'u_value', { constructionBands: true, constructionType: 'external_wall' }).extra_json)
    .toEqual({ age_band: 'D', _vulcan_assembly_v1_overridden: assembly.vulcan_assembly_v1 });
  expect(thermalEntrySwitchPatch(onBand, 'band', 'calculation', { constructionBands: true, constructionType: 'external_wall' }).extra_json)
    .toEqual({ age_band: 'D', ...assembly });
});
