// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { ASSEMBLY_SET_ASIDE_KEY, layersWrote, layerWrittenFields, parseVulcanAssemblyV1FromExtraJson, WALL_LAYERS_SET_ASIDE_KEY } from './assemblyAppliedUi';
import { GROUND_U_VALUE_MANUAL_KEY } from './groundSuspendedFabricSync';
import { HEMIE_DETAIL_FIELDS, isHemieLayeredWall } from './hemieFabric';
import { jsonValuesEqual } from './jsonTypes';

/**
 * How an element's U-value is known ("Thermal values from"): from its age band and construction
 * (existing building only), from a calculation (the assembly layers, or the ground floor's ISO
 * 13370 calculation), or entered. On an existing wall the converter sends a calculation's
 * build-up as HEM:EPC wall layers, not as an entered U-value (`hemie_layers.rs`).
 */
export type ThermalMethod = 'band' | 'calculation' | 'u_value';

const METHOD_TYPES: ReadonlySet<string> = new Set([
  'BuildingElementOpaque', 'BuildingElementTransparent', 'BuildingElementGround', 'BuildingElementAdjacentUnconditionedSpace_Simple',
  'BuildingElementPartyWall',
]);
const PARTY_WALL = 'BuildingElementPartyWall';
const WINDOW = 'BuildingElementTransparent';
const GROUND = 'BuildingElementGround';
/** How a party wall's U-value or resistance is read: it goes with the value. */
const PARTY_WALL_READING_KEYS = ['u_value_interpretation', 'u_value_interpreted_value', 'construction_basis'];
/** A party wall's U-value inputs: its half or whole U, or its resistance, with how the U was read. */
const PARTY_WALL_U_KEYS = ['u_value', 'u_value_whole_wall', 'thermal_resistance_construction', ...PARTY_WALL_READING_KEYS];

/**
 * The keys that hold an element type's entered U-value: a party wall's are its dwelling-side half (or whole) U and
 * resistance; any other type's are the whole element's. A door's "insulated" is taken only with its U-value (HEM:EPC).
 */
const thermalUKeys = (type: string | undefined): readonly string[] =>
  type === PARTY_WALL ? PARTY_WALL_U_KEYS : ['u_value', 'thermal_resistance_construction', 'is_insulated'];

/**
 * The keys a type change drops, as the new type drawn new has none, rather than reuse values that mean something else.
 * Into or out of a party wall (half construction, or whole element): the old type's U inputs and areal heat capacity.
 * Into or out of a window (its U-value is the whole window's, frame included; it has no heat capacity or mass): the old
 * type's U inputs, areal heat capacity and mass distribution. Into or out of a ground floor (its U-value takes in the
 * ground): the old type's U inputs, and the mark that the user typed the floor's U. Between the other types (an
 * opaque element, a door, a wall to an unheated space) the U-value is the element's own, so it stays.
 */
export const typeChangeDroppedKeys = (from: string | undefined, to: string | undefined): readonly string[] => [
  ...((from === PARTY_WALL) !== (to === PARTY_WALL) ? [...thermalUKeys(from), 'areal_heat_capacity'] : []),
  ...((from === WINDOW) !== (to === WINDOW) ? [...thermalUKeys(from), 'areal_heat_capacity', 'mass_distribution_class'] : []),
  ...((from === GROUND) !== (to === GROUND) ? [...thermalUKeys(from), GROUND_U_VALUE_MANUAL_KEY] : []),
];

/**
 * Element types whose thermal values the "Thermal values from" block shows. An existing building's
 * party wall is not one: the converter fixes its resistance and takes only its cavity and lining.
 */
export const thermalMethodElementType = (type: string | undefined, constructionBands: boolean): boolean =>
  !!type && METHOD_TYPES.has(type) && !(constructionBands && type === PARTY_WALL);

/**
 * The methods an element type offers, in order; fewer than two means no choice to show. An
 * existing building takes the age band; a window has no layers.
 */
export function thermalMethods(
  elementType: string,
  constructionBands: boolean,
  /** A ground floor on an existing building has a calculated U-value to take (its drawing is complete). */
  groundCalculated = true,
): { value: ThermalMethod; label: string }[] {
  if (!thermalMethodElementType(elementType, constructionBands)) return [];
  const band = { value: 'band' as const, label: 'Age band' };
  const entered = { value: 'u_value' as const, label: 'U-value' };
  const calculation = {
    value: 'calculation' as const,
    label: 'Layers',
  };
  // A window's band method is its glazing description; entered, it takes U and g.
  if (elementType === 'BuildingElementTransparent') return constructionBands ? [{ ...band, label: 'Glazing description' }, { ...entered, label: 'U and g' }] : [];
  if (constructionBands && elementType === 'BuildingElementGround' && !groundCalculated) return [band, entered];
  return constructionBands ? [band, calculation, entered] : [entered, calculation];
}

const finite = (value: unknown): number | undefined => {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isFinite(number) ? number : undefined;
};
const stated = (element: Element, key: string): number | undefined =>
  finite((element.extra_json as Record<string, unknown> | undefined)?.[key]);

/** Whether an element states a U-value or a resistance, on a party wall the whole wall's too. */
export const statesThermalValue = (element: Element): boolean => stated(element, 'u_value') !== undefined
  || stated(element, 'thermal_resistance_construction') !== undefined
  || (element.type === PARTY_WALL && stated(element, 'u_value_whole_wall') !== undefined);

/**
 * The method an element's stored values say it uses: the one whose value the converter takes. A
 * file holding both a U-value and a band, or a U-value typed over layers, opens on the U-value.
 */
export function inferThermalMethod(
  element: Element,
  constructionBands: boolean,
  /** The ground floor's calculated U-value, for a ground floor. */
  groundComputedU?: number | null,
): ThermalMethod {
  const extra = (element.extra_json ?? {}) as Record<string, unknown>;
  const u = stated(element, 'u_value');
  if (element.type === 'BuildingElementGround') {
    // The converter takes a stated U-value over the floor calculation on every target, so a stated
    // U-value is the calculation's only while it is the calculation's value: an existing building
    // states it; a new build's typed one (the manual mark) stays typed.
    if (u !== undefined) {
      const calculated = groundComputedU != null && Math.abs(groundComputedU - u) < 5e-4;
      return calculated && (constructionBands || extra[GROUND_U_VALUE_MANUAL_KEY] !== true) ? 'calculation' : 'u_value';
    }
    return !constructionBands || parseVulcanAssemblyV1FromExtraJson(extra) ? 'calculation' : 'band';
  }
  if (parseVulcanAssemblyV1FromExtraJson(extra)) return 'calculation';
  const typed = statesThermalValue(element);
  // Layers (or an existing wall's rows) set aside, by a typed U-value or a switch of method, are not sent: the element
  // is on the method the run takes, and Layers brings them back (`thermalMethodSwitchPatch`).
  if (typed) return 'u_value';
  return constructionBands ? 'band' : 'u_value';
}

/**
 * The existing-building construction fields that only work out the U-value, so a stated U-value
 * or calculation replaces them. What else HEM:EPC reads stays:
 * - a wall's age band, wall type and added insulation (with no build-up its default layers give the
 *   heat capacity and the added insulation applies; with one, HEM:EPC reads only the wall type and
 *   ignores `retrofit_insulation`);
 * - a window's glazing type (its g-value unless one is stated, `window.py` `g_value`);
 * - a roof's age band (its rooflights take it, `roof.py`) and insulation location (the roof type
 *   and its default mass distribution class).
 * The roof and floor details (`HEMIE_DETAIL_FIELDS`) only refine the band's U-value, so they go too.
 */
export function bandOnlyFields(constructionType: string | undefined): readonly string[] {
  if (!constructionType || constructionType.endsWith('_wall')) return [];
  if (constructionType === 'window') return ['age_band', 'glazing_gap'];
  const details = HEMIE_DETAIL_FIELDS[constructionType] ?? [];
  if (constructionType.endsWith('_roof')) return ['insulation_thickness', ...details];
  return ['age_band', 'insulation_location', 'insulation_thickness', ...details];
}

/**
 * Where a wall's construction fields show under each method (the UI conventions §4),
 * as the existing-building converter reads them (`hemie.rs`):
 * - under a U-value the age band, wall type and retrofit insulation still give the wall's heat
 *   capacity (HEMIE sums it over the layers it builds from them), so they wait under More;
 * - on Layers with HEMIE's own rows they choose the rows, so they stay in view;
 * - once the rows are edited or a build-up is picked, the layers are the wall's own: retrofit
 *   insulation is not read; the age band (which still reaches the wall's windows and doors) and
 *   the wall type (which still sets HEMIE's air leakage estimate, `infiltration_properties.py`)
 *   wait under More.
 */
export function hemieWallFieldPlacement(constructionType: string | undefined, method: ThermalMethod | undefined,
  extra: Readonly<Record<string, unknown>>): { more: readonly string[]; hidden: readonly string[] } {
  if (!isHemieLayeredWall(constructionType)) return { more: [], hidden: [] };
  if (method === 'u_value') return { more: ['age_band', 'wall_construction_type', 'retrofit_insulation'], hidden: [] };
  if (method === 'calculation' && (Array.isArray(extra.wall_layers) || parseVulcanAssemblyV1FromExtraJson(extra))) {
    return { more: ['age_band', 'wall_construction_type'], hidden: ['retrofit_insulation'] };
  }
  return { more: [], hidden: [] };
}

/**
 * The entered thermal values a window shows with its method: its U- and g-value under "U and g". Under the glazing
 * description the glazing type gives both, and HEM:EPC takes a stated g-value before it (`window.py` `g_value`): a glass
 * label can give a g-value and no window U-value, so the g-value shows there too, blank with the glazing type's.
 */
export function windowEnteredFields(method: ThermalMethod): readonly ('u_value' | 'g_value')[] {
  return method === 'band' ? ['g_value'] : ['u_value', 'g_value'];
}

const isStated = (value: unknown) => value !== undefined && value !== null && value !== '';

/**
 * The construction fields a window does not show under its method: those that only work out what it enters. With both a
 * U- and a g-value the glazing type gives nothing of this window; HEM:EPC then reads it for the home's air leakage
 * alone, which the Fabric tab's answers. One the window states still counts there, so it stays in view, to clear.
 */
export function windowUnaskedFields(method: ThermalMethod | undefined, extra: Readonly<Record<string, unknown>>): readonly string[] {
  if (method !== 'u_value') return [];
  return ['glazing_gap', ...(isStated(extra.age_band) ? [] : ['age_band']), ...(isStated(extra.g_value) && !isStated(extra.glazing_type) ? ['glazing_type'] : [])];
}

/** The More summary's words for the wall fields `hemieWallFieldPlacement` puts there. */
export function hemieWallMoreLabels(placement: { more: readonly string[] }): string[] {
  if (placement.more.includes('retrofit_insulation')) return ['heat capacity (age band, wall type)'];
  return placement.more.includes('age_band') ? ['age band', 'wall type (air leakage)'] : [];
}

/**
 * The write that switches an element to another method: the old method's values go, in one
 * update (one undo step). A heat capacity and mass distribution the user stated stay (every method
 * takes them); those a build-up wrote leave with its layers (`layerWrittenFields`), so the new
 * method's own source applies.
 */
export function thermalMethodSwitchPatch(
  element: Element,
  from: ThermalMethod,
  to: ThermalMethod,
  options: { constructionBands: boolean; constructionType?: string; groundComputedU?: number | null },
): Partial<Element> {
  const extra = { ...((element.extra_json ?? {}) as Record<string, unknown>) };
  const clear = (keys: readonly string[]) => {
    for (const key of keys) delete extra[key];
  };
  const ground = element.type === 'BuildingElementGround';
  const uKeys = thermalUKeys(element.type);
  // A typed U-value over layers set aside (a build-up, or an existing wall's rows) is already the
  // U-value method's: only the layers go. Rows aside go back to the age band, whose rows they are.
  const rowsAside = extra[WALL_LAYERS_SET_ASIDE_KEY];
  if (from === 'calculation' && to === 'band' && Array.isArray(rowsAside)) extra.wall_layers = rowsAside;
  const setAside = extra[ASSEMBLY_SET_ASIDE_KEY] !== undefined || rowsAside !== undefined;
  // A build-up set aside stays aside on every switch but to Layers, which brings it back; the heat capacity and mass
  // distribution the layers wrote go (`layerWrittenFields`).
  if (from === 'calculation' && to === 'u_value' && setAside) clear(layerWrittenFields(extra));
  else if (from === 'calculation') {
    // Rows aside went back to the age band above.
    clear([...uKeys, ...layerWrittenFields(extra), ...(to === 'band' ? [WALL_LAYERS_SET_ASIDE_KEY] : [])]);
    // The build-up is set aside, not dropped, as typing over it does: Layers brings it back. An existing wall's
    // rows are the age band's, so they stay on the age band and wait aside under a U-value.
    if (extra.vulcan_assembly_v1 !== undefined) {
      extra[ASSEMBLY_SET_ASIDE_KEY] = extra.vulcan_assembly_v1;
      delete extra.vulcan_assembly_v1;
    }
    if (to === 'u_value' && Array.isArray(extra.wall_layers)) {
      extra[WALL_LAYERS_SET_ASIDE_KEY] = extra.wall_layers;
      delete extra.wall_layers;
    }
  }
  // Under Layers the U-value is the layers' result, never typed (UI conventions §4): the typed value
  // goes, and layers it set aside come back. An existing wall's rows set aside come back on Layers
  // or the age band, whose rows they are.
  if (from === 'u_value') {
    clear(uKeys);
    if (to === 'calculation' && extra[ASSEMBLY_SET_ASIDE_KEY] !== undefined) {
      extra.vulcan_assembly_v1 = extra[ASSEMBLY_SET_ASIDE_KEY];
      delete extra[ASSEMBLY_SET_ASIDE_KEY];
    }
    if (Array.isArray(rowsAside) && !extra.vulcan_assembly_v1) {
      extra.wall_layers = rowsAside;
      delete extra[WALL_LAYERS_SET_ASIDE_KEY];
    }
  }
  // A wall's edited layers (`wall_layers`) are HEMIE's rows, which Layers starts from: a U-value sets them aside.
  if (from === 'band') clear(bandOnlyFields(options.constructionType));
  if (from === 'band' && to === 'u_value' && Array.isArray(extra.wall_layers)) {
    extra[WALL_LAYERS_SET_ASIDE_KEY] = extra.wall_layers;
    delete extra.wall_layers;
  }
  // Layers a switch set aside come back on Layers.
  if (from === 'band' && to === 'calculation' && extra[ASSEMBLY_SET_ASIDE_KEY] !== undefined && !extra.vulcan_assembly_v1) {
    extra.vulcan_assembly_v1 = extra[ASSEMBLY_SET_ASIDE_KEY];
    delete extra[ASSEMBLY_SET_ASIDE_KEY];
  }
  if (ground) {
    delete extra[GROUND_U_VALUE_MANUAL_KEY];
    // Without construction bands the floor's U-value follows its calculation unless entered.
    if (to === 'u_value') extra[GROUND_U_VALUE_MANUAL_KEY] = true;
    // With construction bands a stated U-value replaces the age band, so the calculation's value is
    // stored as stated. Without them the converter works it out: a stored copy would not follow the drawing.
    if (to === 'calculation' && options.constructionBands && options.groundComputedU != null && options.groundComputedU > 0
      && !parseVulcanAssemblyV1FromExtraJson(extra)) {
      extra.u_value = Number(options.groundComputedU.toFixed(4));
      extra[GROUND_U_VALUE_MANUAL_KEY] = true;
    }
  }
  return { extra_json: extra } as Partial<Element>;
}

/**
 * How the thermal value is entered: a method, or the U-value method's value given as a construction resistance. One
 * control offers them (ThermalMethodControl), in this order: Age band, U-value, R-value, Layers.
 */
export type ThermalEntry = ThermalMethod | 'r_value';

/** The method an entry is: an R-value is the U-value method's, in the other unit. */
export const entryMethod = (entry: ThermalEntry): ThermalMethod => (entry === 'r_value' ? 'u_value' : entry);

/** The entries an element offers, from its methods; R-value where it takes a construction resistance. */
export function thermalEntries(methods: readonly { value: ThermalMethod; label: string }[], takesResistance: boolean): { value: ThermalEntry; label: string }[] {
  const by = (value: ThermalMethod) => methods.filter((method) => method.value === value);
  return [...by('band'), ...by('u_value'), ...(takesResistance && by('u_value').length ? [{ value: 'r_value' as const, label: 'R-value' }] : []), ...by('calculation')];
}

/** The entry an element's stored values state: on the U-value method, R-value while it states a resistance and no U-value. */
export function inferThermalEntry(element: Element, constructionBands: boolean, takesResistance: boolean, groundComputedU?: number | null): ThermalEntry {
  const method = inferThermalMethod(element, constructionBands, groundComputedU);
  return method === 'u_value' && takesResistance && stated(element, 'u_value') === undefined
    && stated(element, 'thermal_resistance_construction') !== undefined ? 'r_value' : method;
}

/**
 * The write that switches an element to another entry, in one update (`thermalMethodSwitchPatch`). Between U-value and
 * R-value the value stated in the other unit goes: HEM takes one or the other.
 */
export function thermalEntrySwitchPatch(
  element: Element,
  from: ThermalEntry,
  to: ThermalEntry,
  options: Parameters<typeof thermalMethodSwitchPatch>[3],
): Partial<Element> {
  if (entryMethod(from) !== entryMethod(to)) return thermalMethodSwitchPatch(element, entryMethod(from), entryMethod(to), options);
  const extra = { ...((element.extra_json ?? {}) as Record<string, unknown>) };
  if (from !== to) delete extra[to === 'r_value' ? 'u_value' : 'thermal_resistance_construction'];
  return { extra_json: extra } as Partial<Element>;
}

/**
 * The stated values a write clears or replaces, for its hint, so none goes unannounced: not what it keeps aside, what
 * the old layers wrote, or the value it copies (`copied`).
 */
export function switchClears(element: Element, patch: Partial<Element>, copied?: string): string[] {
  const before = (element.extra_json ?? {}) as Record<string, unknown>;
  const after = (patch.extra_json ?? {}) as Record<string, unknown>;
  // What moved aside is the same object under its aside key.
  const aside = new Set<unknown>(Object.values(after).filter((value) => typeof value === 'object' && value !== null));
  const layered = { ...before, vulcan_assembly_v1: before.vulcan_assembly_v1 ?? before[ASSEMBLY_SET_ASIDE_KEY] };
  return Object.keys(before).filter((key) => !key.startsWith('_') && key !== copied && !PARTY_WALL_READING_KEYS.includes(key) && before[key] !== undefined && !jsonValuesEqual(before[key], after[key])
    && !aside.has(before[key]) && !layersWrote(layered, key));
}

/**
 * Whether the R-value entry is offered, from the element's schema: not on a window or ground floor, which take no
 * construction resistance, nor a party wall, whose U-value inputs keep their own U / R toggle.
 */
export const takesConstructionResistance = (type: string | undefined, subschema: { properties?: Record<string, unknown> } | null | undefined): boolean =>
  type !== 'BuildingElementTransparent' && type !== 'BuildingElementGround' && type !== 'BuildingElementPartyWall'
  && !!subschema?.properties?.thermal_resistance_construction;
