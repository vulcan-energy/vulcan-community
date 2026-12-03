// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { isPartRoofWall, isStoreyHeightWall, isVaultGable, wallUnderFloorAbove } from './zoneDerivation';
import { isPointInPolygon2D } from './pointInPolygon';

import { pitchFacing } from '../geometry/constants';
import { hemieBandDefaults, type HemieBandDefaults } from './fabricPreset';
import { openNoticeLine } from './openNoticeLine';
import { fieldLabel, valueLabel } from './fieldPresentation';
/**
 * Construction bands: on an existing-building model the converter (vulcan-model-transform
 * `hemie.rs`) takes each element's fabric from the element's own values, else the `HEMIE_` model
 * settings (the age band and a construction per construction type), and fails naming a field
 * neither states. A stated U-value or construction resistance wins over both.
 */
export const HEMIE_AGE_BAND = 'HEMIE_age_band';

// The nation by postcode area, as `postcode_region` in `hemie.rs` gives it: area level, because
// district boundaries cross national borders. Border areas ask the model's stated nation. Both run
// the cases in vulcan-model-transform `tests/fixtures/postcode_regions.json`.
const SCOTLAND_AREAS = new Set(['AB', 'DD', 'DG', 'EH', 'FK', 'G', 'HS', 'IV', 'KA', 'KW', 'KY', 'ML', 'PA', 'PH', 'ZE']);
const WALES_AREAS = new Set(['CF', 'SA']);
const BORDER_AREAS = new Set(['CA', 'CH', 'HR', 'LD', 'LL', 'NP', 'SY', 'TD']);
/** The Crown dependencies, outside the UK. HEM:EPC covers the Isle of Man (IM) as its own region, not the Channel Islands. */
const OUTSIDE_AREAS = new Set(['IM', 'GY', 'JE']);
const ENGLAND_AREAS = new Set(('AL B BA BB BD BH BL BN BR BS CB CM CO CR CT CV CW DA DE DH DL DN DT DY E EC EN EX FY GL GU HA '
  + 'HD HG HP HU HX IG IP KT L LA LE LN LS LU M ME MK N NE NG NN NR NW OL OX PE PL PO PR RG RH RM S SE SG SK SL SM SN SO '
  + 'SP SR SS ST SW TA TF TN TQ TR TS TW UB W WA WC WD WF WN WR WS WV YO').split(' '));

/** The nation the model states for a postcode in a border area. */
export const HEMIE_NATION = 'HEMIE_nation';

/** An untested existing building's leakage inputs: the HEM:EPC form asks them under Air test. */
export const HEMIE_OPEN_FIREPLACES = 'HEMIE_number_of_open_fireplaces';
export const HEMIE_DOUBLE_GLAZING_PERIOD = 'HEMIE_double_glazing_installation_period';
export const HEMIE_HEAT_LOSS_CORRIDOR = 'HEMIE_heat_loss_corridor';
export const HEMIE_AIR_TEST_ROWS: ReadonlySet<string> = new Set([HEMIE_OPEN_FIREPLACES, HEMIE_DOUBLE_GLAZING_PERIOD, HEMIE_HEAT_LOSS_CORRIDOR]);
/** Their labels in Global Settings > Air test, and on the Elements panel's Dwelling rows. */
export const HEMIE_AIR_TEST_LABELS: Readonly<Record<string, string>> = {
  [HEMIE_OPEN_FIREPLACES]: 'Open fireplaces',
  [HEMIE_DOUBLE_GLAZING_PERIOD]: 'Double glazing installed',
  [HEMIE_HEAT_LOSS_CORRIDOR]: 'Heat loss corridor',
};
export const NATIONS = ['England', 'Wales', 'Scotland', 'Northern Ireland'] as const;

/** A well-formed postcode's area, else undefined. */
const postcodeArea = (postcode: string | undefined) =>
  /^([A-Z]{1,2})\d[A-Z\d]?\d[A-Z]{2}$/.exec((postcode ?? '').replace(/\s/g, '').toUpperCase())?.[1];

/** The postcode's area when it spans two nations, so the model states the nation. */
export function postcodeBorderArea(postcode: string | undefined): string | undefined {
  const area = postcodeArea(postcode);
  return area && BORDER_AREAS.has(area) ? area : undefined;
}

/** The postcode's area when it is outside the UK (a Crown dependency). */
export function postcodeOutsideArea(postcode: string | undefined): string | undefined {
  const area = postcodeArea(postcode);
  return area && OUTSIDE_AREAS.has(area) ? area : undefined;
}

/** True for a well-formed postcode whose area is in none of the EPC schemes' nations or outside areas. */
export function postcodeUnrecognised(postcode: string | undefined): boolean {
  const area = postcodeArea(postcode);
  return !!area && !OUTSIDE_AREAS.has(area) && !BORDER_AREAS.has(area) && postcodeRegion(postcode) === undefined;
}

/**
 * The region the converter takes (`region` in `hemie.rs`): derived from the postcode area, or in
 * a border area the stated nation; undefined when neither gives one.
 */
export function postcodeRegion(postcode: string | undefined, statedNation?: string): string | undefined {
  const area = postcodeArea(postcode);
  if (!area) return undefined;
  if (BORDER_AREAS.has(area)) return NATIONS.find((nation) => nation === statedNation);
  if (area === 'BT') return 'Northern Ireland';
  if (area === 'IM') return 'Isle of Man';
  if (SCOTLAND_AREAS.has(area)) return 'Scotland';
  if (WALES_AREAS.has(area)) return 'Wales';
  return ENGLAND_AREAS.has(area) ? 'England' : undefined;
}
/**
 * Under construction bands (`TargetRules.constructionBands`) a fabric preset's U-value would be
 * a documented U-value over the bands, so these types take no preset there.
 */
export const FABRIC_PRESET_TYPES: ReadonlySet<string> = new Set(['BuildingElementOpaque', 'BuildingElementTransparent']);

/**
 * Settings older files carry that the converter no longer reads (`RETIRED_SETTINGS` in `hemie.rs`):
 * a load drops each one and says what to do instead.
 */
export const HEMIE_RETIRED_ROWS: Readonly<Record<string, string>> = {
  HEMIE_region: 'The region setting was removed: it now comes from the postcode. For a postcode area that spans two nations, choose the Nation next to the Postcode in Global Settings.',
  HEMIE_front_door: 'The front door setting was removed: mark the front door on the door itself.',
  HEMIE_infiltration_properties: 'The infiltration setting was removed. With no air test, enter the open fireplaces and glazing date in Global Settings > Air test.',
};

const HEAT_CAPACITY_BANDS = ['Very light', 'Light', 'Medium', 'Heavy', 'Very heavy'] as const;
const BANDED = new Set(['external_wall', 'sheltered_wall', 'party_wall', 'suspended_floor', 'not_edge_insulated_ground_attached_floor',
  'edge_insulated_ground_attached_floor', 'unheated_basement_floor', 'above_external_area_floor']);
const NUMBER_ONLY = new Set(['heated_basement_floor', 'heated_pitched_roof', 'window', 'external_door', 'party_or_sheltered_door',
  'park_home_wall', 'park_home_floor', 'park_home_flat_roof', 'park_home_pitched_roof']);
/**
 * What an existing building's element may state as its areal heat capacity, by its construction
 * type (`heat_capacity_rule` in `hemie.rs`; keep the two in step): the bands (or a number), [] for
 * a number only, undefined when it takes none (the converter sets it from the type, or a party
 * floor or ceiling).
 */
export function hemieHeatCapacityBands(constructionType: string | undefined): readonly string[] | undefined {
  if (!constructionType) return undefined;
  return BANDED.has(constructionType) ? HEAT_CAPACITY_BANDS : NUMBER_ONLY.has(constructionType) ? [] : undefined;
}

/** HEMIE's roof model for a flat or unheated pitched roof insulated at `location` (`roof_model` in `hemie.rs`). */
function roofModel(tables: HemieBandDefaults, flat: boolean, location: unknown) {
  const kind = flat ? 'flat' : 'pitched';
  return `${tables.cold_roof_locations[kind].includes(String(location)) ? 'cold' : 'warm'}_${kind}` as const;
}
const NO_INSULATION = new Set(['mini_flat_roof', 'mini_pitched_roof', 'thatched_roof']);
const ROOF_KIND: Readonly<Record<string, 'flat' | 'pitched'>> = {
  flat_roof: 'flat', mini_flat_roof: 'flat', unheated_pitched_roof: 'pitched', mini_pitched_roof: 'pitched',
};

/**
 * The insulation locations a flat or unheated pitched roof (a bay's too) takes: the cold ones and
 * the warm one (`ROOF_LOCATIONS` in `hemie.rs`). Undefined for another construction, or until the
 * host registers the converter's rules.
 */
export function hemieRoofLocations(constructionType: string): readonly string[] | undefined {
  const tables = hemieBandDefaults();
  return tables ? roofLocations(tables, ROOF_KIND[constructionType]) : undefined;
}
const roofLocations = (tables: HemieBandDefaults, kind: 'flat' | 'pitched' | undefined) =>
  kind ? [...tables.cold_roof_locations[kind], tables.warm_roof_location[kind]] : undefined;

/**
 * The values a construction field offers out of the schema's: a roof's insulation location only
 * those that describe the roof (`hemieRoofLocations`); every value until the host registers the
 * rules, as the converter refuses the others with the fix.
 */
export function hemieOfferedValues(constructionType: string, field: string, values: readonly unknown[]): readonly unknown[] {
  const locations = field === 'insulation_location' ? hemieRoofLocations(constructionType) : undefined;
  return locations ? values.filter((value) => locations.includes(String(value))) : values;
}

/**
 * The location that replaces a roof location which does not describe the roof: the roof's warm
 * location, as HEMIE makes every location but the cold ones warm (a loft's "above joists" is "at
 * rafters"; a flat roof's "at rafters" or "at joists and rafters" is "above joists"). Undefined
 * for a location the roof takes, a value no roof takes, or another construction.
 */
function roofLocationEquivalent(tables: HemieBandDefaults, constructionType: string, location: unknown): string | undefined {
  const kind = ROOF_KIND[constructionType];
  if (!kind || typeof location !== 'string') return undefined;
  const takes = (k: 'flat' | 'pitched') => roofLocations(tables, k)!.includes(location);
  return !takes(kind) && takes(kind === 'flat' ? 'pitched' : 'flat') ? tables.warm_roof_location[kind] : undefined;
}

/**
 * Opening a model: a roof insulation location saved before the editor offered only those that
 * describe the roof takes its equivalent (`roofLocationEquivalent`), in the construction settings
 * and on each roof element, with one open-notice line each. Undefined until the host registers the
 * converter's rules; `settings` is undefined when no setting changes.
 */
export function roofLocationsOnOpen(
  hemieSettings: Readonly<Record<string, string>> | undefined,
  elements: readonly Element[],
  buildType: string | undefined,
): { settings?: Record<string, string>; changed: Record<string, Element>; lines: string[] } | undefined {
  const tables = hemieBandDefaults();
  if (!tables) return undefined;
  const lines: string[] = [];
  const line = (what: string, before: unknown, after: string, type: string) => {
    const was = hemieValueLabel('insulation_location', before, type);
    lines.push(openNoticeLine({
      what: `${what} insulation location`, before: was, after: hemieValueLabel('insulation_location', after, type),
      // A flat roof's type does not change its result; a loft's sets its thermal mass (`roof_kind` in `hemie.rs`).
      why: ROOF_KIND[type] === 'flat'
        ? `${was} is not a location for a flat roof, and HEM:EPC gives both the same result`
        : `${was} is not a location for a pitched roof. HEM:EPC models both as a warm roof, and the roof now also takes the thermal mass of a warm roof, so the result can change`,
    }));
  };
  let settings: Record<string, string> | undefined;
  for (const type of Object.keys(ROOF_KIND)) {
    const key = hemieConstructionSetting(type);
    const setting = parseHemieConstruction(hemieSettings?.[key]);
    const after = roofLocationEquivalent(tables, type, setting?.insulation_location);
    if (!after) continue;
    settings = { ...(settings ?? hemieSettings), [key]: JSON.stringify({ ...setting, insulation_location: after }) };
    line(`${hemieConstructionTypeLabel(type)} fabric default`, setting!.insulation_location, after, type);
  }
  const changed: Record<string, Element> = {};
  for (const element of elements) {
    const type = hemieConstructionType(element, elements, buildType);
    const before = element.extra_json?.insulation_location;
    const after = type && roofLocationEquivalent(tables, type, before);
    if (!after) continue;
    changed[element.id] = { ...element, extra_json: { ...element.extra_json, insulation_location: after } } as Element;
    line(element.name, before, after, type);
  }
  return { settings, changed, lines };
}

/**
 * What HEMIE or the converter takes for a construction field left blank, as a placeholder, where
 * the schema states no default (`ConstructionFieldInput` shows the schema's); undefined otherwise.
 * The value shows bare: the field's "default" tag names its source (the UI conventions
 * §1). The age band and insulation location give the numbers of the converter's age-band tables
 * (`hemieBandDefaults`); until they are known and the host has registered the tables, or where HEMIE
 * works the value out from more than these, it reads "—". The heat capacities are the
 * converter's (`require` in `hemie.rs`).
 */
export function hemieDefaultPlaceholder(constructionType: string, field: string, at: { band?: unknown; location?: unknown } = {}): string | undefined {
  const band = 'ABCDEFGHIJKLM'.indexOf(typeof at.band === 'string' && at.band.length === 1 ? at.band : '-');
  const tables = hemieBandDefaults();
  const byBand = (values: (defaults: HemieBandDefaults) => readonly number[]) => (band < 0 || !tables ? '—' : `${values(tables)[band]}`);
  // A flat or unheated pitched roof with no insulation location has no insulation.
  const located = !['flat_roof', 'unheated_pitched_roof'].includes(constructionType) || (typeof at.location === 'string' && at.location !== '');
  switch (field) {
    case 'areal_heat_capacity':
      return DEFAULT_HEAT_CAPACITY[constructionType]?.toString();
    case 'insulation_thickness':
      if (NO_INSULATION.has(constructionType) || !located) return 'None';
      if (constructionType.endsWith('_floor')) return byBand((t) => t.floor_insulation_mm);
      if (!constructionType.endsWith('_roof')) return undefined;
      return byBand((t) => t.roof_insulation_mm[t.roof_insulation_column[constructionType === 'heated_pitched_roof' ? 'heated_pitched'
        : roofModel(t, constructionType !== 'unheated_pitched_roof', at.location)]]);
    case 'joist_depth':
    case 'rafter_depth':
      return byBand((t) => t.beam_depth_mm);
    case 'ceiling_thermal_conductivity':
    case 'internal_finish_thermal_conductivity':
      return 'Plasterboard';
    case 'percentage_area_of_timber_joists':
    case 'percentage_area_of_timber_rafters':
      return tables ? `${tables.timber_area_percent}` : '—';
    case 'air_gap_thermal_resistance':
      // HEMIE works it out from the roof's characteristics.
      return '—';
    case 'insulation_type':
      return 'As built';
    default:
      return undefined;
  }
}

/** A class as the Fabric tab may state it ("IE"), in the element field's words. */
const MASS_CLASS_WORDS: Readonly<Record<string, string>> = {
  I: 'I: Mass concentrated at internal side', E: 'E: Mass concentrated at external side', IE: 'IE: Mass divided over internal and external side',
  D: 'D: Mass equally distributed', M: 'M: Mass concentrated inside',
};
/** The converter's heat capacity for a door, a window or a room in the roof's slopes that states none (`require` in `hemie.rs`). */
const DEFAULT_HEAT_CAPACITY: Readonly<Record<string, number>> = {
  external_door: 50_000, party_or_sheltered_door: 50_000, heated_pitched_roof: 50_000, window: 20_000,
};

/**
 * The values an existing building's element takes for its own heat capacity and mass distribution
 * when it states none, so their fields show them as placeholders with the "default" tag
 * (the UI conventions §2). As the converter builds them (`construction` in
 * `hemie.rs`): the Fabric tab row (`construction`) over the fixed defaults. A value worked out from
 * more than the type is left out.
 */
export function hemieElementDefaults(constructionType: string | undefined, construction: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  if (!constructionType) return {};
  const rowCapacity = typeof construction.areal_heat_capacity === 'number' ? construction.areal_heat_capacity : undefined;
  const rowMass = typeof construction.mass_distribution_class === 'string'
    ? MASS_CLASS_WORDS[construction.mass_distribution_class.trim().toUpperCase()] ?? construction.mass_distribution_class : undefined;
  const capacity = rowCapacity ?? DEFAULT_HEAT_CAPACITY[constructionType];
  // HEMIE's class for a construction that states none (`hemieBandDefaults`); a loft's and a room in the roof's follow the roof.
  const mass = rowMass ?? hemieBandDefaults()?.default_mass_distribution_class[constructionType];
  return {
    ...(capacity !== undefined ? { areal_heat_capacity: capacity } : {}),
    ...(mass ? { mass_distribution_class: mass } : {}),
  };
}

/** The door element flag that marks the front door; one door only. */
export const HEMIE_FRONT_DOOR = 'is_front_door';
export const hemieConstructionSetting = (constructionType: string): string => `HEMIE_construction_${constructionType}`;

/**
 * The construction fields offered per construction type: those the converter needs a value for,
 * and the simpler insulation inputs (retrofit insulation, insulation thickness, the roof's
 * insulation location). The details (`HEMIE_DETAIL_FIELDS`) and the outside surface
 * (`hemieOutsideSurface`) go under More. An element may override them (see
 * `element_override_keys` in `hemie.rs`).
 */
export const HEMIE_CONSTRUCTION_FIELDS: Readonly<Record<string, readonly string[]>> = {
  external_wall: ['wall_construction_type', 'retrofit_insulation'],
  sheltered_wall: ['wall_construction_type', 'retrofit_insulation'],
  window: ['glazing_type', 'frame_material', 'glazing_gap', 'areal_heat_capacity'],
  external_door: ['areal_heat_capacity'],
  party_or_sheltered_door: ['areal_heat_capacity'],
  flat_roof: ['insulation_location', 'insulation_thickness'],
  unheated_pitched_roof: ['insulation_location', 'insulation_thickness'],
  heated_pitched_roof: ['insulation_thickness', 'areal_heat_capacity'],
  mini_flat_roof: ['insulation_location', 'insulation_thickness'],
  mini_pitched_roof: ['insulation_location', 'insulation_thickness'],
  suspended_floor: ['insulation_thickness'],
  not_edge_insulated_ground_attached_floor: ['insulation_thickness'],
  edge_insulated_ground_attached_floor: ['insulation_thickness'],
  heated_basement_floor: ['insulation_thickness'],
  unheated_basement_floor: ['insulation_thickness'],
  above_external_area_floor: ['insulation_thickness'],
  above_internal_unconditioned_area_floor: ['insulation_thickness'],
  party_floor: ['construction_weight'],
  party_ceiling: ['construction_weight'],
  park_home_wall: [],
  park_home_floor: [],
  park_home_flat_roof: [],
  park_home_pitched_roof: [],
  thatched_roof: ['insulation_thickness'],
};

// The details HEMIE takes (`element_override_keys` in `hemie.rs`; keep the two in step).
const ROOF_DETAILS = ['ceiling_thickness', 'ceiling_thermal_conductivity', 'joist_depth', 'percentage_area_of_timber_joists', 'insulation_thermal_conductivity'];
const LOFT_DETAILS = [...ROOF_DETAILS, 'rafter_depth', 'percentage_area_of_timber_rafters', 'roof_characteristics', 'air_gap_thermal_resistance'];
const FLOOR_DETAILS = ['insulation_type', 'insulation_thermal_conductivity'];
/**
 * The construction details that only refine the U-value worked out from the age band, by
 * construction type (DESNZ-defined): each has a default, so they go under More.
 */
export const HEMIE_DETAIL_FIELDS: Readonly<Record<string, readonly string[]>> = {
  flat_roof: ROOF_DETAILS,
  mini_flat_roof: ROOF_DETAILS,
  unheated_pitched_roof: LOFT_DETAILS,
  mini_pitched_roof: LOFT_DETAILS,
  heated_pitched_roof: ['internal_finish_thickness', 'internal_finish_thermal_conductivity', 'rafter_depth', 'percentage_area_of_timber_rafters', 'insulation_thermal_conductivity'],
  suspended_floor: FLOOR_DETAILS,
  not_edge_insulated_ground_attached_floor: FLOOR_DETAILS,
  edge_insulated_ground_attached_floor: FLOOR_DETAILS,
  heated_basement_floor: FLOOR_DETAILS,
  unheated_basement_floor: FLOOR_DETAILS,
  above_external_area_floor: FLOOR_DETAILS,
  above_internal_unconditioned_area_floor: FLOOR_DETAILS,
  // An unheated pitched roof that is thatched (`ThatchedRoofConstruction`): its insulation is the thatch plus any retrofit.
  thatched_roof: ['insulation_thermal_conductivity'],
};

/**
 * How an outside surface is described (DESNZ-defined): by its colour (the simple
 * default), its material and finish, or a documented solar absorption coefficient. HEMIE ranks
 * the coefficient first, then the material and finish, then the colour.
 */
export type OutsideSurfaceMethod = 'colour' | 'material' | 'coefficient';
export const OUTSIDE_SURFACE_METHOD_LABELS: Readonly<Record<OutsideSurfaceMethod, string>> = {
  colour: 'Colour', material: 'Material and finish', coefficient: 'Coefficient',
};
const WALL_FINISHES = {
  Brick: 'BrickFinish', Render: 'RenderFinish', Timber: 'TimberFinish', 'Metal (uncoated)': 'MetalUncoatedFinish',
  'Metal (coated)': 'MetalCoatedFinish', 'Fibre-cement': 'FibreCementWallFinish', 'Composite panels (metal skins)': 'CompositePanelsFinish',
};
const ROOF_FINISHES = {
  'Concrete roof tile': 'ConcreteRoofTileFinish', 'Clay tile': 'ClayTileFinish', Slate: 'SlateFinish', Asphalt: 'AsphaltFinish',
  Timber: 'TimberFinish', 'Metal (uncoated)': 'MetalUncoatedFinish', 'Metal (coated)': 'MetalCoatedFinish',
  'Fibre-cement': 'FibreCementRoofFinish', 'Composite panels (metal skins)': 'CompositePanelsFinish',
};
const DOOR_FINISHES = {
  Timber: 'TimberFinish', 'Metal (uncoated)': 'MetalUncoatedFinish', 'Metal (coated)': 'MetalCoatedFinish',
  'Composite panels (metal skins)': 'CompositePanelsFinish',
};
const PARK_HOME_WALL_FINISHES = {
  'uPVC vinyl / Plastic': 'ParkHomePlasticFinish', 'Stucco / Aggregate paint': 'ParkHomePaintFinish',
  'Timber / Wood cladding': 'ParkHomeTimberFinish', 'CanExel / Engineered HDF': 'ParkHomeHDFFinish',
};
/**
 * The schema enum of each surface material's finishes, by construction type: HEMIE's
 * `*_SURFACE_MATERIAL_TO_FINISH` (`hemie/models/constructions`), which checks a finish against its
 * material (DESNZ-defined). The schema states the pairing only in HEMIE's code.
 */
const SURFACE_FINISHES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  external_wall: WALL_FINISHES, external_door: DOOR_FINISHES, park_home_wall: PARK_HOME_WALL_FINISHES,
  flat_roof: ROOF_FINISHES, unheated_pitched_roof: ROOF_FINISHES, heated_pitched_roof: ROOF_FINISHES,
  mini_flat_roof: ROOF_FINISHES, mini_pitched_roof: ROOF_FINISHES, park_home_flat_roof: ROOF_FINISHES, park_home_pitched_roof: ROOF_FINISHES,
};
/** Construction types with an outside surface (`outside_surface` in `hemie.rs`), as the editor offers them. */
const OUTSIDE_SURFACE_TYPES = new Set([...Object.keys(SURFACE_FINISHES), 'above_external_area_floor', 'park_home_floor', 'thatched_roof']);

/** The ways a construction type's outside surface can be described; undefined when it has none. */
export function hemieOutsideSurface(constructionType: string | undefined): readonly OutsideSurfaceMethod[] | undefined {
  if (!constructionType || !OUTSIDE_SURFACE_TYPES.has(constructionType)) return undefined;
  return SURFACE_FINISHES[constructionType] ? ['colour', 'material', 'coefficient'] : ['colour', 'coefficient'];
}

/** The schema enum that lists a surface material's finishes, on its construction type. */
export function hemieFinishEnum(constructionType: string, material: unknown): string | undefined {
  return typeof material === 'string' ? SURFACE_FINISHES[constructionType]?.[material] : undefined;
}

/**
 * The fields of each outside surface method. The coefficient is `solar_absorption_coefficient` in
 * a construction setting and `solar_absorption_coeff` on an element.
 */
export function outsideSurfaceKeys(coefficientKey: string): Readonly<Record<OutsideSurfaceMethod, readonly string[]>> {
  return { colour: ['colour'], material: ['surface_material', 'finish'], coefficient: [coefficientKey] };
}

/** The method the stated values use, HEMIE's ranking first; undefined when none is stated. */
export function statedOutsideSurfaceMethod(values: Readonly<Record<string, unknown>>, coefficientKey: string): OutsideSurfaceMethod | undefined {
  const keys = outsideSurfaceKeys(coefficientKey);
  return (['coefficient', 'material', 'colour'] as const).find((method) => keys[method].some((key) => values[key] !== undefined && values[key] !== null && values[key] !== ''));
}

const JOISTS = ['joist_depth', 'percentage_area_of_timber_joists'];
const RAFTERS = ['rafter_depth', 'percentage_area_of_timber_rafters'];
/**
 * The details a roof or floor shows for its insulation location, as HEMIE reads them (`roof.py`):
 * a cold roof its joists, a warm pitched roof its rafters, a warm flat roof neither; a roof with no
 * location has no insulation, so no beams. Until the host registers the converter's rules
 * (`hemieBandDefaults`), a located roof shows both, and so hides none.
 */
export function hemieDetailFields(constructionType: string, location: unknown): readonly string[] {
  const details = HEMIE_DETAIL_FIELDS[constructionType] ?? [];
  const flat = constructionType === 'flat_roof' || constructionType === 'mini_flat_roof';
  if (!flat && constructionType !== 'unheated_pitched_roof' && constructionType !== 'mini_pitched_roof') return details;
  const where = typeof location === 'string' && location !== '' ? location : undefined;
  const tables = hemieBandDefaults();
  if (where && !tables) return details;
  const beams = !where || !tables ? [] : roofModel(tables, flat, where).startsWith('cold') ? JOISTS : flat ? [] : RAFTERS;
  return details.filter((key) => ![...JOISTS, ...RAFTERS].includes(key) || beams.includes(key));
}

/** The details a location hides that are stated in `values`, to clear when the location changes. */
export function hemieHiddenDetails(constructionType: string, location: unknown, values: Readonly<Record<string, unknown>>): string[] {
  const shown = hemieDetailFields(constructionType, location);
  return (HEMIE_DETAIL_FIELDS[constructionType] ?? []).filter((key) => !shown.includes(key) && values[key] !== undefined);
}

/** "ceiling thickness", "outside surface": what an element's More holds, for the group's hint. */
export function hemieMoreLabels(constructionType: string, details: boolean, location: unknown): string[] {
  const label = (field: string) => { const text = hemieFieldLabel(field).replace(/ \(.*\)$/, ''); return text.charAt(0).toLowerCase() + text.slice(1); };
  return [...(details ? hemieDetailFields(constructionType, location) : []).map(label), ...(hemieOutsideSurface(constructionType) ? ['outside surface'] : [])];
}

/** The element fields under its editor's More: the details and the outside surface. */
export function hemieMoreKeys(constructionType: string): string[] {
  return [...(HEMIE_DETAIL_FIELDS[constructionType] ?? []), ...(hemieOutsideSurface(constructionType) ? ['colour', 'surface_material', 'finish', 'solar_absorption_coeff'] : [])];
}

/**
 * Every construction field an element or setting may state for its type: the main fields, the
 * details and the outside surface.
 */
export function hemieConstructionKeys(constructionType: string): string[] {
  return [...(HEMIE_CONSTRUCTION_FIELDS[constructionType] ?? []), ...(HEMIE_DETAIL_FIELDS[constructionType] ?? []),
    ...(hemieOutsideSurface(constructionType) ? ['colour'] : []), ...(SURFACE_FINISHES[constructionType] ? ['surface_material', 'finish'] : [])];
}

/**
 * Element fields only the existing-building converter reads (`ELEMENT_ONLY_KEYS` in `hemie.rs`);
 * no other input takes them, so another target leaves them out.
 */
export const HEMIE_ELEMENT_KEYS = [
  'age_band', HEMIE_FRONT_DOOR, 'wall_construction_type', 'wall_layers', 'glazing_type', 'frame_material', 'glazing_gap',
  'insulation_location', 'construction_weight', 'retrofit_insulation', 'insulation_thickness', 'adjacent_space_type',
  'basement_depth_descriptor', 'basement_air_volume', 'thatched', 'insulation_type', 'insulation_thermal_conductivity',
  'ceiling_thickness', 'ceiling_thermal_conductivity', 'joist_depth', 'percentage_area_of_timber_joists', 'roof_characteristics',
  'rafter_depth', 'percentage_area_of_timber_rafters', 'air_gap_thermal_resistance', 'internal_finish_thickness',
  'internal_finish_thermal_conductivity', 'surface_material', 'finish', 'is_insulated',
] as const;

/** The existing-building fields an element holds in its extra_json. */
export function hemieLeftoverKeys(element: Element): string[] {
  const extra = (element.extra_json ?? {}) as Record<string, unknown>;
  return HEMIE_ELEMENT_KEYS.filter((key) => extra[key] !== undefined && extra[key] !== null && extra[key] !== '');
}

const UNITS: Readonly<Record<string, string>> = {
  glazing_gap: 'mm', insulation_thickness: 'mm', areal_heat_capacity: 'J/m²·K', basement_air_volume: 'm³',
  power_limit_battery_import: 'kW',
  ceiling_thickness: 'mm', internal_finish_thickness: 'mm', joist_depth: 'mm', rafter_depth: 'mm',
  percentage_area_of_timber_joists: '%', percentage_area_of_timber_rafters: '%', air_gap_thermal_resistance: 'm²·K/W',
  insulation_thermal_conductivity: 'W/m·K', ceiling_thermal_conductivity: 'W/m·K', internal_finish_thermal_conductivity: 'W/m·K',
};
/** A flat roof's insulation location, as the converter takes it: at the joists is a cold roof, above them a warm roof. */
const FLAT_ROOF_LOCATIONS: Readonly<Record<string, string>> = { at_joists: 'At joists (cold roof)', above_joists: 'Above joists (warm roof)' };
const words = (value: string) => value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, ' ');

/** "External wall": a construction type as people read it. */
const CONSTRUCTION_TYPE_LABELS: Readonly<Record<string, string>> = {
  not_edge_insulated_ground_attached_floor: 'Ground floor, no edge insulation',
  edge_insulated_ground_attached_floor: 'Ground floor, edge insulated',
};
export const hemieConstructionTypeLabel = (type: string): string => CONSTRUCTION_TYPE_LABELS[type] ?? words(type);

/** "Glazing gap (mm)": a construction field with its unit. */
export function hemieFieldLabel(field: string): string {
  const label = fieldLabel(field);
  return UNITS[field] ? `${label} (${UNITS[field]})` : label;
}

/** "12 mm", "Wood or PVC", "Yes": a construction field's value with its unit, for the construction type when given. */
export function hemieValueLabel(field: string, value: unknown, constructionType?: string): string {
  if (field === 'glazing_gap' && value === 16) return '16 mm or more';
  if (field === 'insulation_location' && (constructionType === 'flat_roof' || constructionType === 'mini_flat_roof')) {
    const label = FLAT_ROOF_LOCATIONS[String(value)];
    if (label) return label;
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  // Edited wall layers: their count.
  if (Array.isArray(value)) return `${value.length} layers`;
  return typeof value === 'number' ? `${value}${UNITS[field] ? ` ${UNITS[field]}` : ''}` : valueLabel(String(value), words(String(value)));
}

const GROUND_FLOOR_CONSTRUCTIONS: Readonly<Record<string, string>> = {
  Slab_no_edge_insulation: 'not_edge_insulated_ground_attached_floor',
  Slab_edge_insulation: 'edge_insulated_ground_attached_floor',
  Suspended_floor: 'suspended_floor',
  Heated_basement: 'heated_basement_floor',
  Unheated_basement: 'unheated_basement_floor',
};

/** A field as the converter reads it: the element's own, else its extra_json. */
export function hemieElementValue(element: Element, key: string): unknown {
  const own = (element as unknown as Record<string, unknown>)[key];
  if (own !== undefined && own !== null && own !== '') return own;
  const extra = element.extra_json as Record<string, unknown> | undefined;
  const value = extra?.[key];
  return value === null || value === '' ? undefined : value;
}

/** The wall an opening is in, by its parent element's name. */
function hostWall(element: Element, elements: readonly Element[]): Element | undefined {
  const host = hemieElementValue(element, 'parent_element');
  return host === undefined ? undefined : elements.find((other) => other.name === host);
}

const level = (element: Element) => Math.round(element.coordinates?.[0]?.z ?? 0);
const planePitch = (element: Element) => {
  const pitch = hemieElementValue(element, 'pitch');
  return element.type === 'BuildingElementOpaque' && (element.coordinates?.length ?? 0) >= 3 && !element.extra_json?.dormer_bundle
    && typeof pitch === 'number' && pitchFacing(pitch) === 'up' ? pitch : undefined;
};
const hasProfile = (element: Element) => Boolean((hemieElementValue(element, 'geometry_face') as { top_profile?: unknown } | undefined)?.top_profile);

/** A bay bundle's roof plane: the converter gives it a bay roof construction. */
function isBayRoof(element: Element): boolean {
  const tag = element.extra_json?.hemie_bundle as { kind?: string; role?: string } | undefined;
  return tag?.kind === 'bay' && tag.role === 'roof';
}

/**
 * The top storey's level when it is a room in the roof, as `hemie.rs` decides it: heated slopes
 * over it, a gable among its walls, and its plain external walls under the common wall height for
 * at least half their length.
 */
export function roomInRoofLevel(elements: readonly Element[]): number | undefined {
  const walls = elements.filter((element) => (element.coordinates?.length ?? 0) === 2 && hemieElementValue(element, 'is_external_door') !== true
    && !element.extra_json?.dormer_bundle && !isPartRoofWall(element) && !isVaultGable(element, elements)
    && ['BuildingElementOpaque', 'BuildingElementPartyWall', 'BuildingElementAdjacentUnconditionedSpace_Simple'].includes(element.type));
  if (!walls.length) return undefined;
  const top = Math.max(...walls.map(level));
  const heatedAbove = top > 0 && elements.some((plane) => (planePitch(plane) ?? 0) > 0
    && hemieElementValue(plane, 'is_unheated_pitched_roof') !== true && (level(plane) === top || level(plane) === top + 1));
  const topWalls = walls.filter((wall) => level(wall) === top);
  let common = 0;
  let low = 0;
  for (const wall of topWalls) {
    if (wall.type !== 'BuildingElementOpaque' || hasProfile(wall)) continue;
    const [a, b] = wall.coordinates;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    common += length;
    if (Number(hemieElementValue(wall, 'height')) < COMMON_WALL_HEIGHT) low += length;
  }
  return heatedAbove && topWalls.some(hasProfile) && low >= common / 2 ? top : undefined;
}
const COMMON_WALL_HEIGHT = 1.8;

/**
 * The open notice's lead sentence for an existing building saved before HEM:EPC took the wall height as the
 * ceiling height of a storey with no storey above it (`CEILING_UNDER_ROOF_CSV_VERSION`,
 * `epc-floor-zone`): under a roof or a party ceiling. The walls do not change, but the ceiling
 * height HEM:EPC takes, and so its results, do. None when every storey wall has a storey or a room
 * in the roof over it (a room in the roof's own walls do not count).
 */
export function ceilingUnderRoofOnOpen(elements: readonly Element[]): string[] {
  const all = [...elements];
  const room = roomInRoofLevel(elements);
  const walls = all.filter((el) => isStoreyHeightWall(el) && el.coordinates.length === 2 && level(el) !== room);
  return walls.some((wall) => !wallUnderFloorAbove(wall, all))
    ? ['Vulcan now uses the wall height as the ceiling height of a storey with no storey above it, because the floor zone sits only between storeys. The HEM:EPC and overheating results change.']
    : [];
}

/**
 * A flat plane over a room in the roof: the ceiling under the ridge, which takes the unheated
 * pitched roof construction.
 */
function isRoomInRoofCeiling(element: Element, elements: readonly Element[]): boolean {
  const room = roomInRoofLevel(elements);
  // ponytail: by level, where the converter takes the planes over the room's building part; a flat roof
  // at that level over another part counts too. Match the converter's plan test if models need it.
  return planePitch(element) !== undefined && room !== undefined && (level(element) === room || level(element) === room + 1);
}

/** Roof constructions the converter builds once per building part, from all of the part's planes. */
const SHARED_ROOF_TYPES: ReadonlySet<string> = new Set(['flat_roof', 'unheated_pitched_roof', 'thatched_roof', 'heated_pitched_roof',
  'mini_flat_roof', 'mini_pitched_roof', 'park_home_flat_roof', 'park_home_pitched_roof']);

const planCentroid = (element: Element) => {
  const points = element.coordinates ?? [];
  return { x: points.reduce((sum, p) => sum + p.x, 0) / points.length, y: points.reduce((sum, p) => sum + p.y, 0) / points.length };
};

/**
 * The other roof planes that share this plane's construction: the converter gives one set of
 * values to a building part's planes of one roof construction, and fails when their stated
 * values differ (`Ctx::agreed` in `hemie.rs`). Empty for any other element.
 */
export function sharedRoofPlanes(element: Element, elements: readonly Element[], buildType?: string): Element[] {
  // A thatched plane is a loft plane that states it is thatched: the planes must agree.
  const roofType = (plane: Element) => hemieConstructionType(plane, elements, buildType)?.replace('thatched_roof', 'unheated_pitched_roof');
  const type = planePitch(element) === undefined ? undefined : roofType(element);
  if (!type || !SHARED_ROOF_TYPES.has(type)) return [];
  // ponytail: the building part is the ground floor under the plane's centre, where the converter
  // uses the storey outlines; a plane over no ground floor matches others over none. Match the
  // converter's part test if extensions without their own ground floor need it.
  const grounds = elements.filter((other) => other.type === 'BuildingElementGround' && (other.coordinates?.length ?? 0) >= 3);
  const part = (plane: Element) => {
    const centre = planCentroid(plane);
    return grounds.findIndex((ground) => isPointInPolygon2D(centre, ground.coordinates));
  };
  const own = part(element);
  // Over no ground floor the part is not known here: claim no sharing rather than a false one.
  if (own < 0) return [];
  return elements.filter((other) => other.id !== element.id && !other.isPlaceholder && planePitch(other) !== undefined
    && roofType(other) === type && part(other) === own);
}

/** The build type that gives the main walls, ground floor and roof the park home constructions. */
export const PARK_HOME = 'park home';

/** The build type the model states: the one chosen in Global Settings, else the file's. */
export function statedBuildType(settings: { build_type?: string; unreadMetadataRows?: Record<string, string> } | undefined): string | undefined {
  return settings?.build_type ?? settings?.unreadMetadataRows?.General_build_type;
}

/**
 * The construction type the converter gives an element, as `hemie.rs` maps it (wall lines by
 * element type, roof planes by pitch, a bay's roof, a room in the roof's flat ceiling, ground
 * floors by floor type, floors over an unheated space, party floors and ceilings, windows, doors
 * by their wall, a thatched loft's planes; on a park home, its main walls, ground floor and roof); undefined for an element
 * it takes no construction from.
 */
export function hemieConstructionType(element: Element, elements: readonly Element[] = [], buildType?: string): string | undefined {
  const type = hemieBaseConstructionType(element, elements);
  // A bay's, conservatory's or dormer's elements keep their own constructions; a roof part's slopes are the roof's.
  const part = (element.extra_json?.hemie_bundle as { kind?: string } | undefined)?.kind;
  if (buildType !== PARK_HOME || element.extra_json?.dormer_bundle || part === 'bay' || part === 'conservatory') return type;
  switch (type) {
    case 'external_wall':
      return level(element) === roomInRoofLevel(elements) ? type : 'park_home_wall';
    case 'flat_roof':
      return 'park_home_flat_roof';
    case 'unheated_pitched_roof':
    case 'thatched_roof':
      return isRoomInRoofCeiling(element, elements) ? type : 'park_home_pitched_roof';
    default:
      return element.type === 'BuildingElementGround' ? 'park_home_floor' : type;
  }
}

function hemieBaseConstructionType(element: Element, elements: readonly Element[]): string | undefined {
  const pitch = hemieElementValue(element, 'pitch');
  const line = (element.coordinates?.length ?? 0) === 2;
  switch (element.type) {
    case 'BuildingElementTransparent':
      return 'window';
    case 'BuildingElementPartyWall':
      return line ? 'party_wall' : undefined;
    case 'BuildingElementAdjacentUnconditionedSpace_Simple':
      if (line) return 'sheltered_wall';
      return typeof pitch === 'number' && pitchFacing(pitch) === 'down' ? 'above_internal_unconditioned_area_floor' : undefined;
    case 'BuildingElementGround':
      return GROUND_FLOOR_CONSTRUCTIONS[String(hemieElementValue(element, 'floor_type'))];
    case 'BuildingElementAdjacentConditionedSpace':
      if (line || hemieElementValue(element, '_vulcan_ui_party_element') !== true || typeof pitch !== 'number') return undefined;
      return pitchFacing(pitch) === 'down' ? 'party_floor' : 'party_ceiling';
    case 'BuildingElementOpaque':
      if (hemieElementValue(element, 'is_external_door') === true) {
        const wall = hostWall(element, elements)?.type;
        return wall === 'BuildingElementPartyWall' || wall === 'BuildingElementAdjacentUnconditionedSpace_Simple'
          ? 'party_or_sheltered_door' : 'external_door';
      }
      if (line) return 'external_wall';
      if (typeof pitch !== 'number') return undefined;
      if (isBayRoof(element)) return pitch === 0 ? 'mini_flat_roof' : 'mini_pitched_roof';
      if (pitch === 0) return isRoomInRoofCeiling(element, elements) ? 'unheated_pitched_roof' : 'flat_roof';
      if (pitchFacing(pitch) === 'down') return 'above_external_area_floor';
      if (pitchFacing(pitch) === 'up' && hemieElementValue(element, 'is_unheated_pitched_roof') !== true) return 'heated_pitched_roof';
      if (pitchFacing(pitch) === 'up') return hemieElementValue(element, 'thatched') === true ? 'thatched_roof' : 'unheated_pitched_roof';
      return undefined;
    default:
      return undefined;
  }
}

/**
 * An existing building's loft with no insulation location anywhere (its own or the construction
 * setting) runs as uninsulated. New models start it at 'unknown' (`applyNewModelStart`), so a load
 * gives a saved model's blank the same: the patched settings, or undefined when nothing changes.
 * A loft or setting that states a location or a U-value keeps it.
 */
export function unknownLoftLocation(
  hemieSettings: Readonly<Record<string, string>> | undefined,
  elements: readonly Element[],
  buildType: string | undefined,
): Record<string, string> | undefined {
  const key = hemieConstructionSetting('unheated_pitched_roof');
  const setting = parseHemieConstruction(hemieSettings?.[key]);
  const stated = (value: unknown) => value !== undefined && value !== null && value !== '';
  // A stated U-value needs no location: the converter takes the U-value (`hemie.rs`), as it takes a build-up's.
  if (stated(setting?.insulation_location) || stated(setting?.u_value)) return undefined;
  const blankLoft = elements.some((element) => hemieConstructionType(element, elements, buildType) === 'unheated_pitched_roof'
    && hemieElementValue(element, 'insulation_location') === undefined && hemieElementValue(element, 'u_value') === undefined
    && hemieElementValue(element, 'vulcan_assembly_v1') === undefined);
  return blankLoft ? { ...hemieSettings, [key]: JSON.stringify({ ...setting, insulation_location: 'unknown' }) } : undefined;
}

/** The roof constructions with an insulation location: blank means no insulation (`roof.py`). */
export const ROOF_LOCATION_TYPES: readonly string[] = Object.keys(HEMIE_CONSTRUCTION_FIELDS)
  .filter((type) => HEMIE_CONSTRUCTION_FIELDS[type]!.includes('insulation_location'));
/** What an existing building's roof starts with: insulation in an unknown location, which takes the age band's thickness. */
export const ROOF_START: Readonly<Record<string, unknown>> = { insulation_location: 'unknown' };

/**
 * The settings with every roof construction at `ROOF_START` that states no location or U-value: a
 * new existing-building model, or one switched to existing building, starts its roofs there. A
 * saved model keeps its blank, which the Fabric tab and the roof warn about.
 */
export function withRoofStart(hemieSettings: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const next = { ...hemieSettings };
  for (const type of ROOF_LOCATION_TYPES) {
    const key = hemieConstructionSetting(type);
    const setting = parseHemieConstruction(next[key]);
    if (next[key] !== undefined && !setting) continue;
    if (setting?.insulation_location !== undefined || setting?.u_value !== undefined) continue;
    next[key] = JSON.stringify({ ...setting, ...ROOF_START });
  }
  return next;
}

/** A setting that holds only the roof start: no drawn roof of its type needs it listed. */
export const isRoofStartOnly = (cell: string | undefined): boolean =>
  JSON.stringify(parseHemieConstruction(cell)) === JSON.stringify(ROOF_START);

/**
 * A roof whose insulation location is blank (its own, else its row's) has no insulation: the line
 * that says so where the location is chosen; undefined for any other construction or location.
 */
export function noRoofLocationNote(constructionType: string, location: unknown): string | undefined {
  if (constructionType !== 'flat_roof' && constructionType !== 'unheated_pitched_roof') return undefined;
  return typeof location === 'string' && location !== '' ? undefined
    : 'With no location, the roof has no insulation. If you do not know the location, choose Not known.';
}

/**
 * What replaces a Fabric tab row on an element, as the converter takes it (`construction` in
 * `hemie.rs`): a build-up or edited wall layers ("layers"), a U-value or resistance ("U-value"),
 * a window's U- and g-value ("U and g"); else its own age band or descriptions, which replace only
 * those values of the row; undefined when it takes the row as it is. An outside surface or heat
 * capacity does not change the U-value, so it is not counted.
 */
export type HemieRowUse = 'layers' | 'U-value' | 'U and g' | 'age band' | 'descriptions';
export function hemieRowUse(element: Element, constructionType: string): HemieRowUse | undefined {
  const has = (key: string) => hemieElementValue(element, key) !== undefined;
  // The converter takes a build-up as layers on a wall only, and edited rows on an external wall only.
  if (has('vulcan_assembly_v1') && (constructionType === 'external_wall' || constructionType === 'sheltered_wall')) return 'layers';
  // A ground floor's resistance gives its U-value (`hemie.rs`), as an element's U-value or resistance does.
  if (has('u_value') || has('thermal_resistance_construction') || has('thermal_resistance_floor_construction')) {
    return constructionType === 'window' && has('g_value') ? 'U and g' : 'U-value';
  }
  const rows = hemieElementValue(element, 'wall_layers');
  if (constructionType === 'external_wall' && Array.isArray(rows) && rows.length > 0) return 'layers';
  const descriptions = [...(HEMIE_CONSTRUCTION_FIELDS[constructionType] ?? []), ...(HEMIE_DETAIL_FIELDS[constructionType] ?? [])]
    .filter((key) => key !== 'areal_heat_capacity');
  if (descriptions.some(has)) return 'descriptions';
  return has('age_band') ? 'age band' : undefined;
}

/** A part of a Fabric tab row's summary; `tone` marks a value the run needs, or one that removes the roof's insulation. */
export type HemieRowPart = Readonly<{ text: string; tone?: 'error' | 'warning' }>;
/** The roofs whose stated thickness the converter refuses with no location: a bay roof too. */
const THICKNESS_NEEDS_LOCATION = new Set(['flat_roof', 'unheated_pitched_roof', 'mini_flat_roof', 'mini_pitched_roof']);
/** Constructions whose values do not come from the age band. */
const NOT_BANDED = new Set(['party_floor', 'party_ceiling']);
const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/**
 * The values a Fabric tab row gives an element that takes it: each main field as stated, else its
 * default (`hemieDefaultPlaceholder`, or the schema's through `schemaDefault`), then the stated
 * details and outside surface, then the age band. A main field with neither a value nor a default
 * reads "not stated", marked as an error when the run says the row needs it (`blocked`). The heat
 * capacity is not a description: it stays under the row's More.
 */
export function hemieRowSummary(
  constructionType: string,
  fields: Readonly<Record<string, unknown>>,
  at: { band?: string; schemaDefault?: (field: string) => unknown; blocked?: (field: string) => boolean } = {},
): HemieRowPart[] {
  const main = (HEMIE_CONSTRUCTION_FIELDS[constructionType] ?? [])
    .filter((field) => field !== 'areal_heat_capacity' && !(field === 'glazing_gap' && fields.glazing_type === 'single'));
  const parts: HemieRowPart[] = [];
  const location = fields.insulation_location;
  for (const field of main) {
    const value = fields[field] ?? at.schemaDefault?.(field) ?? undefined;
    const placeholder = fields[field] === undefined ? hemieDefaultPlaceholder(constructionType, field, { band: at.band, location }) : undefined;
    if (field === 'insulation_location') {
      const note = noRoofLocationNote(constructionType, location);
      if (note) parts.push({ text: 'no location, so no insulation', tone: 'warning' });
      else if (location === 'unknown') parts.push({ text: 'location not known' });
      else if (location !== undefined) parts.push({ text: hemieValueLabel(field, location, constructionType) });
    } else if (field === 'insulation_thickness') {
      const thickness = fields[field] ?? placeholder;
      if (fields[field] !== undefined && THICKNESS_NEEDS_LOCATION.has(constructionType) && (location === undefined || location === '')) {
        parts.push({ text: 'thickness not used: no location', tone: 'warning' });
        continue;
      }
      // A roof with no location already says it has no insulation; a band not yet known gives "—".
      if (thickness === undefined || thickness === '—' || (thickness === 'None' && noRoofLocationNote(constructionType, location))) continue;
      parts.push({ text: thickness === 'None' || thickness === '0' ? (constructionType === 'thatched_roof' ? 'no added insulation' : 'no insulation') : `${thickness} mm insulation` });
    } else if (typeof value === 'boolean') {
      parts.push({ text: `${value ? '' : 'no '}${lower(hemieFieldLabel(field))}` });
    } else if (value !== undefined && value !== null) {
      parts.push({ text: hemieValueLabel(field, value, constructionType) });
    } else if (placeholder === undefined) {
      parts.push({ text: `${lower(hemieFieldLabel(field).replace(/ \(.*\)$/, ''))} not stated`, ...(at.blocked?.(field) ? { tone: 'error' as const } : {}) });
    }
  }
  // The stated details and outside surface: a number names its field. A beam the location does not read is left out, as HEMIE ignores it.
  const unread = hemieHiddenDetails(constructionType, location, fields);
  const extras = [...hemieConstructionKeys(constructionType).filter((key) => !HEMIE_CONSTRUCTION_FIELDS[constructionType]!.includes(key)), 'solar_absorption_coefficient'];
  for (const field of extras.filter((key) => fields[key] !== undefined && !unread.includes(key))) {
    const value = hemieValueLabel(field, fields[field], constructionType);
    parts.push({ text: typeof fields[field] === 'number' ? `${lower(hemieFieldLabel(field).replace(/ \(.*\)$/, ''))} ${value}` : value });
  }
  if (!NOT_BANDED.has(constructionType)) {
    const band = at.band ? `age band ${at.band}` : 'age band';
    parts.push({ text: parts.length ? band : `From ${band}` });
  }
  return parts.map((part, index) => (index === 0 ? { ...part, text: part.text.charAt(0).toUpperCase() + part.text.slice(1) } : part));
}

/** A construction setting's fields, or undefined when the setting is absent or not a JSON object. */
export function parseHemieConstruction(cell: string | undefined): Record<string, unknown> | undefined {
  if (!cell) return undefined;
  try {
    const value: unknown = JSON.parse(cell);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether a window is double glazed, as the converter asks before it needs the double glazing
 * installation period (`double_glazed` in hemie.rs): a window's own glazing type, else the window
 * construction's.
 */
export function hasDoubleGlazedWindow(elements: readonly Element[], settings: Readonly<Record<string, string>> | undefined): boolean {
  const construction = parseHemieConstruction(settings?.[hemieConstructionSetting('window')]);
  return elements.some((element) => !element.isPlaceholder && hemieConstructionType(element, elements) === 'window'
    && (hemieElementValue(element, 'glazing_type') ?? construction?.glazing_type) === 'double');
}

export type HemieFabric = Readonly<{
  constructionType: string;
  /** The element's age band: its own, its host wall's (an opening), else the Defaults'. */
  band?: string;
  /** An opening's host wall's own age band, which HEMIE gives the opening over the Defaults'. */
  hostBand?: string;
}>;

/** An element's construction type and age band under construction bands; undefined when the converter takes none. */
export function hemieFabric(
  element: Element,
  settings: Readonly<Record<string, string>> | undefined,
  elements: readonly Element[] = [],
  buildType?: string,
): HemieFabric | undefined {
  const constructionType = hemieConstructionType(element, elements, buildType);
  if (!constructionType) return undefined;
  const opening = element.type === 'BuildingElementTransparent' || constructionType.endsWith('_door');
  const host = opening ? hostWall(element, elements) : undefined;
  const hostBand = host ? hemieElementValue(host, 'age_band') : undefined;
  const band = hemieElementValue(element, 'age_band') ?? hostBand ?? settings?.[HEMIE_AGE_BAND];
  return {
    constructionType,
    ...(band ? { band: String(band) } : {}),
    hostBand: hostBand === undefined ? undefined : String(hostBand),
  };
}
