// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import fabricValues from '../../../../../crates/vulcan-model-transform/src/fabric_values.json';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { HEMIE_CONSTRUCTION_FIELDS, hemieRowSummary, hemieElementDefaults, hasDoubleGlazedWindow, hemieConstructionType, hemieFabric, hemieHeatCapacityBands, hemieFieldLabel, hemieDefaultPlaceholder, hemieValueLabel,
  hemieConstructionKeys, hemieDetailFields, hemieHiddenDetails, hemieFinishEnum, hemieOutsideSurface, statedOutsideSurfaceMethod, postcodeBorderArea, postcodeOutsideArea, postcodeRegion, statedBuildType,
  ROOF_LOCATION_TYPES, withRoofStart, hemieRoofLocations, hemieOfferedValues, roofLocationsOnOpen, hemieRowUse,
  besideRowUValue, replacedByRowUValue } from '../hemieFabric';
import { setFabricPresetRules } from '../fabricPreset';
import { fakeFabricPresetRules, registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();

const line = [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }];
const plane = [...line, { x: 4, y: 4, z: 0 }];
const el = (fields: Record<string, unknown>) => ({ id: 'e', name: 'E', zoneId: 'z', coordinates: line, ...fields }) as unknown as Element;
const settings = { HEMIE_age_band: 'D', HEMIE_construction_external_wall: '{"wall_construction_type":"cavity"}' };

it('maps elements to the construction type the converter gives them', () => {
  expect(hemieConstructionType(el({ type: 'BuildingElementOpaque', pitch: 90 }))).toBe('external_wall');
  expect(hemieConstructionType(el({ type: 'BuildingElementOpaque', is_external_door: true }))).toBe('external_door');
  expect(hemieConstructionType(el({ type: 'BuildingElementOpaque', coordinates: plane, pitch: 0 }))).toBe('flat_roof');
  expect(hemieConstructionType(el({ type: 'BuildingElementOpaque', coordinates: plane, pitch: 35, is_unheated_pitched_roof: true }))).toBe('unheated_pitched_roof');
  // A thatched loft plane takes the thatched roof construction (`hemie.rs`); a heated slope never does.
  expect(hemieConstructionType(el({ type: 'BuildingElementOpaque', coordinates: plane, pitch: 35, is_unheated_pitched_roof: true, extra_json: { thatched: true } }))).toBe('thatched_roof');
  expect(hemieConstructionType(el({ type: 'BuildingElementOpaque', coordinates: plane, pitch: 35, extra_json: { thatched: true } }))).toBe('heated_pitched_roof');
  expect(hemieConstructionType(el({ type: 'BuildingElementGround', coordinates: plane, floor_type: 'Suspended_floor' }))).toBe('suspended_floor');
  expect(hemieConstructionType(el({ type: 'BuildingElementPartyWall' }))).toBe('party_wall');
  expect(hemieConstructionType(el({ type: 'BuildingElementTransparent' }))).toBe('window');
  expect(hemieConstructionType(el({ type: 'BuildingElementOpaque', coordinates: plane, pitch: 90 }))).toBeUndefined();
  const party = { type: 'BuildingElementAdjacentConditionedSpace', coordinates: plane, extra_json: { _vulcan_ui_party_element: true } };
  expect(hemieConstructionType(el({ ...party, pitch: 180 }))).toBe('party_floor');
  expect(hemieConstructionType(el({ ...party, pitch: 0 }))).toBe('party_ceiling');
  expect(hemieConstructionType(el({ ...party, pitch: 0, extra_json: {} }))).toBeUndefined();
  const unheated = { type: 'BuildingElementAdjacentUnconditionedSpace_Simple', coordinates: plane };
  expect(hemieConstructionType(el({ ...unheated, pitch: 180 }))).toBe('above_internal_unconditioned_area_floor');
  expect(hemieConstructionType(el({ ...unheated, pitch: 0 }))).toBeUndefined();
  const bayRoof = { type: 'BuildingElementOpaque', coordinates: plane, extra_json: { hemie_bundle: { kind: 'bay', role: 'roof' } } };
  expect(hemieConstructionType(el({ ...bayRoof, pitch: 0 }))).toBe('mini_flat_roof');
  expect(hemieConstructionType(el({ ...bayRoof, pitch: 35 }))).toBe('mini_pitched_roof');
});

it('gives a park home its main walls, ground floor and roof the park home constructions', () => {
  const park = (fields: Record<string, unknown>) => hemieConstructionType(el(fields), [], 'park home');
  expect(park({ type: 'BuildingElementOpaque', pitch: 90 })).toBe('park_home_wall');
  expect(park({ type: 'BuildingElementGround', coordinates: plane, floor_type: 'Suspended_floor' })).toBe('park_home_floor');
  expect(park({ type: 'BuildingElementOpaque', coordinates: plane, pitch: 0 })).toBe('park_home_flat_roof');
  expect(park({ type: 'BuildingElementOpaque', coordinates: plane, pitch: 35, is_unheated_pitched_roof: true })).toBe('park_home_pitched_roof');
  expect(park({ type: 'BuildingElementOpaque', coordinates: plane, pitch: 35, is_unheated_pitched_roof: true, extra_json: { thatched: true } })).toBe('park_home_pitched_roof');
  expect(park({ type: 'BuildingElementOpaque', coordinates: plane, pitch: 0, extra_json: { hemie_bundle: { kind: 'bay', role: 'roof' } } })).toBe('mini_flat_roof');
  expect(park({ type: 'BuildingElementOpaque', coordinates: plane, pitch: 35, is_unheated_pitched_roof: true, extra_json: { hemie_bundle: { kind: 'roof', role: 'slope:Front' } } })).toBe('park_home_pitched_roof');
  expect(park({ type: 'BuildingElementTransparent' })).toBe('window');
  expect(statedBuildType({ unreadMetadataRows: { General_build_type: 'park home' } })).toBe('park home');
});

it("gives a room in the roof's flat ceiling the unheated pitched roof construction", () => {
  const up = (z: number) => [{ x: 0, y: 0, z }, { x: 4, y: 0, z }];
  const storey = [el({ id: 'w0', type: 'BuildingElementOpaque', coordinates: up(0), pitch: 90, height: 2.5 })];
  const room = [
    el({ id: 'k', type: 'BuildingElementOpaque', coordinates: up(1), pitch: 90, height: 1.2 }),
    el({ id: 'g', type: 'BuildingElementOpaque', coordinates: up(1), pitch: 90, height: 2, extra_json: { geometry_face: { top_profile: [] } } }),
    el({ id: 's', type: 'BuildingElementOpaque', coordinates: plane.map((p) => ({ ...p, z: 2 })), pitch: 45 }),
  ];
  const ceiling = el({ id: 'c', type: 'BuildingElementOpaque', coordinates: plane.map((p) => ({ ...p, z: 2 })), pitch: 0 });
  expect(hemieConstructionType(ceiling, [...storey, ...room, ceiling])).toBe('unheated_pitched_roof');
  // Without the gable the top floor is a storey, and the flat plane a flat roof.
  expect(hemieConstructionType(ceiling, [...storey, room[0]!, room[2]!, ceiling])).toBe('flat_roof');
});

it('gives a door in a party or sheltered wall the party or sheltered door construction', () => {
  const walls = [el({ name: 'PW', type: 'BuildingElementPartyWall' }), el({ name: 'SW', type: 'BuildingElementAdjacentUnconditionedSpace_Simple' }), el({ name: 'EW', type: 'BuildingElementOpaque', pitch: 90 })];
  const door = (host: string) => el({ id: 'door', type: 'BuildingElementOpaque', is_external_door: true, parent_element: host });
  expect(hemieConstructionType(door('PW'), walls)).toBe('party_or_sheltered_door');
  expect(hemieConstructionType(door('SW'), walls)).toBe('party_or_sheltered_door');
  expect(hemieConstructionType(door('EW'), walls)).toBe('external_door');
});

it('takes the band and construction from the element, else its host wall, else the Defaults', () => {
  const wall = el({ type: 'BuildingElementOpaque', pitch: 90 });
  expect(hemieFabric(wall, [wall], { settings })).toMatchObject({ constructionType: 'external_wall', band: 'D' });
  const extension = el({ name: 'X', type: 'BuildingElementOpaque', pitch: 90, extra_json: { age_band: 'K', wall_construction_type: 'timber frame' } });
  expect(hemieFabric(extension, [extension], { settings })).toMatchObject({ band: 'K' });
  expect(hemieFabric(el({ type: 'Appliance' }), [], { settings })).toBeUndefined();
  const window = el({ type: 'BuildingElementTransparent', parent_element: 'X' });
  expect(hemieFabric(window, [extension, window], { settings })).toMatchObject({ band: 'K', hostBand: 'K' });
  expect(hemieFabric(window, [wall, window], { settings })).toMatchObject({ band: 'D', hostBand: undefined });
});

it('labels fields and values for people, with units', () => {
  expect(hemieFieldLabel('glazing_gap')).toBe('Glazing gap (mm)');
  expect(hemieFieldLabel('areal_heat_capacity')).toBe('Heat capacity per area (J/m²·K)');
  expect(hemieValueLabel('glazing_gap', 12)).toBe('12 mm');
  expect(hemieValueLabel('frame_material', 'wood or PVC')).toBe('Wood or PVC');
  expect(hemieValueLabel('insulation_location', 'at_joists')).toBe('At joists');
  expect(hemieValueLabel('wall_layers', [{ material: 'PIR', thickness_mm: 100 }, { material: 'Brick', thickness_mm: 225 }])).toBe('2 layers');
  expect(hemieValueLabel('insulation_location', 'at_joists', 'flat_roof')).toBe('At joists (cold roof)');
  expect(hemieValueLabel('insulation_location', 'above_joists', 'mini_flat_roof')).toBe('Above joists (warm roof)');
  expect(hemieValueLabel('glazing_gap', 16)).toBe('16 mm or more');
  // A close shading value reads as the window's own menu names it.
  expect(hemieValueLabel('overhang', 'small fixed canopy')).toBe('Small canopy or veranda (under 1.5 m)');
  expect(hemieValueLabel('side_fin_left', 'frosted glass')).toBe('Frosted glass');
  expect(hemieValueLabel('retrofit_insulation', true)).toBe('Yes');
});

it('knows every UK postcode area and the Crown dependency areas', () => {
  // The 121 UK postcode areas (BT included) and the three Crown dependency areas.
  const areas = ('AB AL B BA BB BD BH BL BN BR BS BT CA CB CF CH CM CO CR CT CV CW DA DD DE DG DH DL DN DT DY E EC EH EN '
    + 'EX FK FY G GL GU HA HD HG HP HR HS HU HX IG IP IV KA KT KW KY L LA LD LE LL LN LS LU M ME MK ML N NE NG NN NP NR '
    + 'NW OL OX PA PE PH PL PO PR RG RH RM S SA SE SG SK SL SM SN SO SP SR SS ST SW SY TA TD TF TN TQ TR TS TW UB W WA '
    + 'WC WD WF WN WR WS WV YO ZE GY IM JE').split(' ');
  expect(areas).toHaveLength(124);
  const unknown = areas.filter((area) => {
    const postcode = `${area}1 1AA`;
    return !postcodeRegion(postcode) && !postcodeBorderArea(postcode) && !postcodeOutsideArea(postcode);
  });
  expect(unknown).toEqual([]);
});

it('gives each postcode area the nation the converter gives it (the shared cases)', () => {
  // hemie.rs `postcode_areas_match_the_shared_cases` runs the same cases.
  const fixture = JSON.parse(readFileSync(join(import.meta.dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/postcode_regions.json'), 'utf8')) as Record<string, unknown>;
  const classes = Object.entries(fixture).filter((entry): entry is [string, string[]] => Array.isArray(entry[1]));
  expect(classes.length).toBeGreaterThan(5);
  for (const [nation, areas] of classes) {
    for (const area of areas) {
      const postcode = `${area}1 1AA`;
      const got = postcodeRegion(postcode) ?? (postcodeBorderArea(postcode) ? 'border' : postcodeOutsideArea(postcode) ? 'outside' : 'unknown');
      expect(got, area).toBe(nation);
    }
  }
});

it('derives the region from the postcode area, and asks it in a border area', () => {
  expect(['MK40 1AA', 'cf10 1aa', 'EH1 1AA', 'BT1 1AA', 'IM1 1AA'].map((postcode) => postcodeRegion(postcode)))
    .toEqual(['England', 'Wales', 'Scotland', 'Northern Ireland', 'Isle of Man']);
  for (const outside of ['GY1 1AA', 'JE2 1AA']) expect(postcodeRegion(outside)).toBeUndefined();
  for (const outside of ['IM1 1AA', 'GY1 1AA', 'JE2 1AA']) expect(postcodeOutsideArea(outside)).toBe(outside.slice(0, 2));
  expect(postcodeBorderArea('CH5 1AA')).toBe('CH');
  expect(postcodeRegion('CH5 1AA')).toBeUndefined();
  expect(postcodeRegion('CH5 1AA', 'Wales')).toBe('Wales');
  expect(postcodeRegion('MK40 1AA', 'Wales')).toBe('England');
  for (const malformed of ['', 'MK40', 'XX1 1AA', 'M1X 1AA1', undefined]) expect(postcodeRegion(malformed)).toBeUndefined();
});

it('offers each construction type the areal heat capacity the converter takes', () => {
  // `heat_capacity_rule` in hemie.rs: each match arm's types and what they take.
  const rust = readFileSync(join(import.meta.dirname, '../../../../../crates/vulcan-model-transform/src/hemie.rs'), 'utf8');
  const body = /fn heat_capacity_rule[^{]*\{([\s\S]*?)\n\}/.exec(rust)![1]!;
  const arms = [...body.matchAll(/((?:\|?\s*"[a-z_]+"\s*)+)=> HeatCapacity::(\w+)(?:\(&(\w+)\))?/g)]
    .map(([, types, rule, table]) => ({ types: [...types!.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]!), rule, table }));
  expect(arms.length).toBeGreaterThan(2);
  // The classes the converter reads a band by (`fabric_values.json`).
  const labels = fabricValues.areal_heat_capacity.classes;
  for (const { types, rule, table } of arms) {
    for (const type of types) {
      if (rule === 'Fixed') expect(hemieHeatCapacityBands(type), type).toBeUndefined();
      else {
        expect(rule, type).toBe('Bands');
        const length = Number(new RegExp(`const ${table}: \\[f64; (\\d)\\]`).exec(rust)![1]);
        expect(hemieHeatCapacityBands(type), type).toEqual(labels);
        expect(hemieHeatCapacityBands(type), type).toHaveLength(length);
      }
    }
  }
  // The `_ =>` arm: a number only; party floors and ceilings take no heat capacity.
  for (const type of ['heated_basement_floor', 'heated_pitched_roof', 'window', 'external_door', 'party_or_sheltered_door',
    'park_home_wall', 'park_home_floor', 'park_home_flat_roof', 'park_home_pitched_roof']) {
    expect(arms.some(({ types }) => types.includes(type)), type).toBe(false);
    expect(hemieHeatCapacityBands(type), type).toEqual([]);
  }
  for (const type of ['party_floor', 'party_ceiling', undefined]) expect(hemieHeatCapacityBands(type)).toBeUndefined();
});

it('shows the door, window and room-in-roof slope heat capacity the converter fills as the placeholder', () => {
  // The converter's values, through its catalogue (`hemie_band_defaults` `filled_heat_capacity`).
  expect(hemieDefaultPlaceholder('external_door', 'areal_heat_capacity')).toBe('50000');
  expect(hemieDefaultPlaceholder('party_or_sheltered_door', 'areal_heat_capacity')).toBe('50000');
  expect(hemieDefaultPlaceholder('window', 'areal_heat_capacity')).toBe('20000');
  expect(hemieDefaultPlaceholder('window', 'glazing_type')).toBeUndefined();
  expect(hemieDefaultPlaceholder('heated_pitched_roof', 'areal_heat_capacity')).toBe('50000');
  expect(hemieDefaultPlaceholder('suspended_floor', 'areal_heat_capacity')).toBeUndefined();
  // The Fabric tab offers it, as it does a door's.
  expect(HEMIE_CONSTRUCTION_FIELDS.heated_pitched_roof).toContain('areal_heat_capacity');
});

const schema = JSON.parse(readFileSync(join(import.meta.dirname, '../../../../../data/schemas/hem_epc_orchestrator_input.schema.json'), 'utf8')) as {
  $defs: Record<string, { properties?: Record<string, unknown>; enum?: string[] }>;
};
const mapping = (schema.$defs.Geometry!.properties!.constructions as { additionalProperties: { discriminator: { mapping: Record<string, string> } } })
  .additionalProperties.discriminator.mapping;
const fieldsOf = (type: string) => Object.keys(schema.$defs[mapping[type]!.split('/').pop()!]!.properties ?? {});
const DETAILS = new Set(['insulation_type', 'insulation_thermal_conductivity', 'ceiling_thickness', 'ceiling_thermal_conductivity', 'joist_depth',
  'percentage_area_of_timber_joists', 'roof_characteristics', 'rafter_depth', 'percentage_area_of_timber_rafters', 'air_gap_thermal_resistance',
  'internal_finish_thickness', 'internal_finish_thermal_conductivity', 'surface_material', 'finish']);

it('offers every roof, floor and outside surface detail a construction type takes, and no other', () => {
  for (const type of Object.keys(mapping)) {
    const offered = hemieConstructionKeys(type);
    const takes = fieldsOf(type);
    for (const key of offered) expect(takes, `${type} ${key}`).toContain(key);
    for (const key of takes.filter((k) => DETAILS.has(k))) expect(offered, `${type} ${key}`).toContain(key);
  }
});

it('lists each surface material\'s finishes from its schema enum, as HEMIE pairs them', () => {
  for (const type of Object.keys(mapping)) {
    const material = schema.$defs[mapping[type]!.split('/').pop()!]!.properties?.surface_material as { anyOf?: { $ref?: string }[] } | undefined;
    const materials = schema.$defs[material?.anyOf?.[0]?.$ref?.split('/').pop() ?? '']?.enum ?? [];
    expect(hemieOutsideSurface(type)?.includes('material') ?? false, type).toBe(materials.length > 0);
    for (const value of materials) expect(schema.$defs[hemieFinishEnum(type, value) ?? '']?.enum?.length, `${type} ${value}`).toBeGreaterThan(0);
  }
  expect(hemieFinishEnum('external_wall', 'Fibre-cement')).toBe('FibreCementWallFinish');
  expect(hemieFinishEnum('flat_roof', 'Fibre-cement')).toBe('FibreCementRoofFinish');
  expect(hemieFinishEnum('park_home_wall', 'CanExel / Engineered HDF')).toBe('ParkHomeHDFFinish');
  expect(hemieOutsideSurface('above_external_area_floor')).toEqual(['colour', 'coefficient']);
  expect(hemieOutsideSurface('suspended_floor')).toBeUndefined();
});

it('ranks the stated outside surface as HEMIE does', () => {
  expect(statedOutsideSurfaceMethod({}, 'solar_absorption_coeff')).toBeUndefined();
  expect(statedOutsideSurfaceMethod({ colour: 'Dark' }, 'solar_absorption_coeff')).toBe('colour');
  expect(statedOutsideSurfaceMethod({ colour: 'Dark', surface_material: 'Brick' }, 'solar_absorption_coeff')).toBe('material');
  expect(statedOutsideSurfaceMethod({ colour: 'Dark', solar_absorption_coefficient: 0.5 }, 'solar_absorption_coefficient')).toBe('coefficient');
});

it('reads "—" for a band value until the host registers the converter\'s tables', () => {
  setFabricPresetRules(null);
  try {
    expect(hemieDefaultPlaceholder('flat_roof', 'insulation_thickness', { band: 'K', location: 'at_joists' })).toBe('—');
    expect(hemieDefaultPlaceholder('flat_roof', 'percentage_area_of_timber_joists')).toBe('—');
  } finally {
    setFabricPresetRules(fakeFabricPresetRules);
  }
});

it('shows the defaults the schema does not state as placeholders, by type, age band and location', () => {
  // The schema's own defaults (`ConstructionFieldInput` shows them).
  for (const field of ['ceiling_thickness', 'internal_finish_thickness', 'insulation_thermal_conductivity', 'colour', 'roof_characteristics']) {
    expect(hemieDefaultPlaceholder('flat_roof', field), field).toBeUndefined();
  }
  expect(hemieDefaultPlaceholder('flat_roof', 'ceiling_thermal_conductivity')).toBe('Plasterboard');
  expect(hemieDefaultPlaceholder('suspended_floor', 'insulation_type')).toBe('As built');
  expect(hemieDefaultPlaceholder('flat_roof', 'percentage_area_of_timber_joists')).toBe('13');
  expect(hemieDefaultPlaceholder('external_wall', 'surface_material')).toBeUndefined();
  // Insulation thickness and beam depths by the band's tables.
  const at = (band: string, location?: string) => ({ band, location });
  expect(hemieDefaultPlaceholder('flat_roof', 'insulation_thickness', { location: 'at_joists' })).toBe('—');
  expect(hemieDefaultPlaceholder('flat_roof', 'insulation_thickness', at('K', 'at_joists'))).toBe('175');
  expect(hemieDefaultPlaceholder('flat_roof', 'insulation_thickness', at('K'))).toBe('None');
  expect(hemieDefaultPlaceholder('unheated_pitched_roof', 'insulation_thickness', at('K', 'at_joists'))).toBe('270');
  expect(hemieDefaultPlaceholder('unheated_pitched_roof', 'insulation_thickness', at('K', 'unknown'))).toBe('270');
  expect(hemieDefaultPlaceholder('unheated_pitched_roof', 'insulation_thickness', at('K', 'at_rafters'))).toBe('285');
  expect(hemieDefaultPlaceholder('heated_pitched_roof', 'insulation_thickness', at('L'))).toBe('238');
  expect(hemieDefaultPlaceholder('suspended_floor', 'insulation_thickness', at('H'))).toBe('0');
  expect(hemieDefaultPlaceholder('above_external_area_floor', 'insulation_thickness', at('M'))).toBe('140');
  for (const type of ['mini_flat_roof', 'mini_pitched_roof', 'thatched_roof']) {
    expect(hemieDefaultPlaceholder(type, 'insulation_thickness', at('K', 'at_joists')), type).toBe('None');
  }
  expect(hemieDefaultPlaceholder('unheated_pitched_roof', 'joist_depth')).toBe('—');
  expect(hemieDefaultPlaceholder('unheated_pitched_roof', 'joist_depth', at('G'))).toBe('100');
  expect(hemieDefaultPlaceholder('heated_pitched_roof', 'rafter_depth', at('H'))).toBe('150');
  expect(hemieFieldLabel('percentage_area_of_timber_joists')).toBe('Timber joist area (%)');
  expect(hemieFieldLabel('insulation_thermal_conductivity')).toBe('Insulation thermal conductivity (W/m·K)');
  expect(hemieValueLabel('insulation_type', 'as built')).toBe('As built');
});

it('shows a roof the beams its insulation location reads', () => {
  const beams = (type: string, location?: string) => hemieDetailFields(type, location).filter((key) => /joist|rafter/.test(key));
  expect(beams('unheated_pitched_roof', 'at_joists')).toEqual(['joist_depth', 'percentage_area_of_timber_joists']);
  expect(beams('unheated_pitched_roof', 'at_joists_and_rafters')).toEqual(['joist_depth', 'percentage_area_of_timber_joists']);
  expect(beams('unheated_pitched_roof', 'unknown')).toEqual(['joist_depth', 'percentage_area_of_timber_joists']);
  expect(beams('mini_pitched_roof', 'at_rafters')).toEqual(['rafter_depth', 'percentage_area_of_timber_rafters']);
  expect(beams('flat_roof', 'above_joists')).toEqual([]);
  expect(beams('flat_roof', 'at_joists')).toEqual(['joist_depth', 'percentage_area_of_timber_joists']);
  // HEMIE reads a flat roof at the joists and rafters as warm: no joists.
  expect(beams('flat_roof', 'at_joists_and_rafters')).toEqual([]);
  // A saved joist depth the location does not read stays out of the row summary.
  expect(hemieRowSummary('flat_roof', { insulation_location: 'at_joists_and_rafters', joist_depth: 100 }).map((part) => part.text).join(', '))
    .not.toContain('joist depth');
  expect(hemieRowSummary('flat_roof', { insulation_location: 'at_joists', joist_depth: 100 }).map((part) => part.text).join(', ')).toContain('joist depth 100 mm');
  expect(beams('unheated_pitched_roof')).toEqual([]);
  expect(beams('heated_pitched_roof')).toEqual(['rafter_depth', 'percentage_area_of_timber_rafters']);
  expect(hemieDetailFields('unheated_pitched_roof', undefined)).toContain('ceiling_thickness');
  expect(hemieHiddenDetails('unheated_pitched_roof', 'at_rafters', { joist_depth: 100, rafter_depth: 150 })).toEqual(['joist_depth']);
});

it('finds a double-glazed window as the converter does: the window\'s own glazing, else the window construction\'s', () => {
  const window = (extra_json: Record<string, unknown> = {}) => el({ type: 'BuildingElementTransparent', extra_json });
  const double = { HEMIE_construction_window: '{"glazing_type":"double"}' };
  expect(hasDoubleGlazedWindow([window()], double)).toBe(true);
  expect(hasDoubleGlazedWindow([window({ glazing_type: 'single' })], double)).toBe(false);
  expect(hasDoubleGlazedWindow([window({ glazing_type: 'double' })], {})).toBe(true);
  expect(hasDoubleGlazedWindow([el({ type: 'BuildingElementOpaque', pitch: 90 })], double)).toBe(false);
});

it('gives an existing element\'s own fields the values a blank takes, for their placeholders', () => {
  // The converter's heat capacity, and HEMIE's mass distribution for the construction.
  expect(hemieElementDefaults('external_door')).toEqual({ areal_heat_capacity: 50000, mass_distribution_class: 'D: Mass equally distributed' });
  expect(hemieElementDefaults('window')).toEqual({ areal_heat_capacity: 20000, mass_distribution_class: 'D: Mass equally distributed' });
  expect(hemieElementDefaults('heated_basement_floor')).toEqual({ mass_distribution_class: 'IE: Mass divided over internal and external side' });
  // A wall's heat capacity comes from its layers, not a fixed value; a loft's mass from its roof type.
  expect(hemieElementDefaults('external_wall')).toEqual({ mass_distribution_class: 'D: Mass equally distributed' });
  expect(hemieElementDefaults('unheated_pitched_roof')).toEqual({});
  expect(hemieElementDefaults(undefined)).toEqual({});
  expect(hemieElementDefaults('park_home_flat_roof')).toEqual({ mass_distribution_class: 'D: Mass equally distributed' });
  expect(hemieElementDefaults('park_home_pitched_roof')).toEqual({ mass_distribution_class: 'IE: Mass divided over internal and external side' });
  expect(hemieElementDefaults('thatched_roof')).toEqual({ mass_distribution_class: 'E: Mass concentrated at external side' });
});

it('shows what the converter sends: the Fabric tab row over the fixed defaults', () => {
  // The converter starts from the row (`settings.construction`) and overlays the element's own values (hemie.rs).
  expect(hemieElementDefaults('external_door', { areal_heat_capacity: 20000, mass_distribution_class: 'IE' }))
    .toEqual({ areal_heat_capacity: 20000, mass_distribution_class: 'IE: Mass divided over internal and external side' });
  expect(hemieElementDefaults('external_door', { mass_distribution_class: 'E: Mass concentrated at external side' }))
    .toEqual({ areal_heat_capacity: 50000, mass_distribution_class: 'E: Mass concentrated at external side' });
});

it('starts every roof with an insulation location at unknown, and keeps a stated location, U-value or unreadable row', () => {
  expect(ROOF_LOCATION_TYPES).toEqual(['flat_roof', 'unheated_pitched_roof', 'mini_flat_roof', 'mini_pitched_roof']);
  expect(withRoofStart({
    HEMIE_age_band: 'D',
    HEMIE_construction_flat_roof: '{"insulation_location":"above_joists"}',
    HEMIE_construction_unheated_pitched_roof: '{"u_value":0.2}',
    HEMIE_construction_mini_flat_roof: 'not json',
    HEMIE_construction_mini_pitched_roof: '{"insulation_thickness":50}',
  })).toEqual({
    HEMIE_age_band: 'D',
    HEMIE_construction_flat_roof: '{"insulation_location":"above_joists"}',
    HEMIE_construction_unheated_pitched_roof: '{"u_value":0.2}',
    HEMIE_construction_mini_flat_roof: 'not json',
    HEMIE_construction_mini_pitched_roof: '{"insulation_thickness":50,"insulation_location":"unknown"}',
  });
});

it('offers each roof only the insulation locations that describe it', () => {
  expect(hemieRoofLocations('unheated_pitched_roof')).toEqual(['at_joists', 'at_joists_and_rafters', 'unknown', 'at_rafters']);
  expect(hemieRoofLocations('mini_pitched_roof')).toEqual(hemieRoofLocations('unheated_pitched_roof'));
  expect(hemieRoofLocations('flat_roof')).toEqual(['at_joists', 'unknown', 'above_joists']);
  expect(hemieRoofLocations('mini_flat_roof')).toEqual(hemieRoofLocations('flat_roof'));
  expect(hemieRoofLocations('external_wall')).toBeUndefined();
  // The schema's values, filtered in the schema's order; any other field keeps them all.
  const schema = ['at_joists', 'at_rafters', 'at_joists_and_rafters', 'above_joists', 'unknown'];
  expect(hemieOfferedValues('unheated_pitched_roof', 'insulation_location', schema)).toEqual(['at_joists', 'at_rafters', 'at_joists_and_rafters', 'unknown']);
  expect(hemieOfferedValues('flat_roof', 'insulation_location', schema)).toEqual(['at_joists', 'above_joists', 'unknown']);
  expect(hemieOfferedValues('flat_roof', 'colour', schema)).toEqual(schema);
  // Until the host registers the rules, every value stays.
  setFabricPresetRules(null);
  try {
    expect(hemieOfferedValues('flat_roof', 'insulation_location', schema)).toEqual(schema);
  } finally {
    setFabricPresetRules(fakeFabricPresetRules);
  }
});

it('moves a saved roof location that does not describe the roof to its equivalent on open, in the settings and on the element', () => {
  const loft = el({ id: 'l', name: 'Loft', type: 'BuildingElementOpaque', coordinates: plane, pitch: 35, is_unheated_pitched_roof: true,
    extra_json: { insulation_location: 'above_joists', insulation_thickness: 100 } });
  const flat = el({ id: 'f', name: 'Flat', type: 'BuildingElementOpaque', coordinates: plane, pitch: 0, extra_json: { insulation_location: 'at_joists' } });
  const saved = {
    HEMIE_age_band: 'D',
    HEMIE_construction_flat_roof: '{"insulation_location":"at_joists_and_rafters","insulation_thickness":50}',
    HEMIE_construction_unheated_pitched_roof: '{"insulation_location":"at_joists"}',
    HEMIE_construction_mini_flat_roof: '{"insulation_location":"at_rafters"}',
  };
  const fix = roofLocationsOnOpen(saved, [loft, flat], undefined)!;
  expect(JSON.parse(fix.settings!.HEMIE_construction_flat_roof!)).toEqual({ insulation_location: 'above_joists', insulation_thickness: 50 });
  expect(JSON.parse(fix.settings!.HEMIE_construction_mini_flat_roof!)).toEqual({ insulation_location: 'above_joists' });
  expect(fix.settings!.HEMIE_construction_unheated_pitched_roof).toBe(saved.HEMIE_construction_unheated_pitched_roof);
  expect(fix.settings!.HEMIE_age_band).toBe('D');
  expect(Object.keys(fix.changed)).toEqual(['l']);
  expect(fix.changed.l!.extra_json).toEqual({ insulation_location: 'at_rafters', insulation_thickness: 100 });
  expect(fix.lines).toEqual([
    'Flat roof fabric default insulation location changed from At joists and rafters to Above joists (warm roof), because At joists and rafters is not a location for a flat roof, and HEM:EPC gives both the same result',
    'Mini flat roof fabric default insulation location changed from At rafters to Above joists (warm roof), because At rafters is not a location for a flat roof, and HEM:EPC gives both the same result',
    'Loft insulation location changed from Above joists to At rafters, because Above joists is not a location for a pitched roof. HEM:EPC models both as a warm roof, and the roof now also takes the thermal mass of a warm roof, so the result can change',
  ]);
  // A model that holds only locations its roofs take changes nothing.
  expect(roofLocationsOnOpen(fix.settings, [flat], undefined)).toEqual({ settings: undefined, changed: {}, lines: [] });
  // Until the host registers the rules, open leaves the model as it is.
  setFabricPresetRules(null);
  try {
    expect(roofLocationsOnOpen(saved, [loft], undefined)).toBeUndefined();
  } finally {
    setFabricPresetRules(fakeFabricPresetRules);
  }
});

it('counts edited layers as an external or sheltered wall\'s own, as the converter sends them', () => {
  const wall = { extra_json: { wall_layers: [{ material: 'Brick', thickness_mm: 225 }] } } as unknown as Element;
  expect(hemieRowUse(wall, 'external_wall')).toBe('layers');
  expect(hemieRowUse(wall, 'sheltered_wall')).toBe('layers');
  // HEM:EPC takes no layers for a party wall.
  expect(hemieRowUse(wall, 'party_wall')).toBeUndefined();
});

it('says what to do under a field beside a held U-value, and keeps a ground floor\'s insulation with no line', () => {
  for (const type of ['heated_pitched_roof', 'thatched_roof']) {
    expect(besideRowUValue(type, 'insulation_thickness')).toBe('Enter the insulation thickness if you know it.');
  }
  expect(besideRowUValue('suspended_floor', 'insulation_thickness')).toBe('');
  expect(replacedByRowUValue('suspended_floor', { u_value: 0.2 }, 'insulation_thickness')).toBe(false);
  // A saved mean reads to 3 decimals in the row's summary.
  expect(hemieRowSummary('external_wall', { u_value: (60 * 0.2 + 30 * 0.34) / 90 })[0]!.text).toBe('U-value 0.247 W/m²·K');
});
