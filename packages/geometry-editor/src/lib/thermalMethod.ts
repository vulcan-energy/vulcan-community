// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { ASSEMBLY_SET_ASIDE_KEY, layerWrittenFields, parseVulcanAssemblyV1FromExtraJson, setAsideAssemblyEnvelope, WALL_LAYERS_SET_ASIDE_KEY } from './assemblyAppliedUi';
import { GROUND_U_VALUE_MANUAL_KEY } from './groundSuspendedFabricSync';
import { HEMIE_DETAIL_FIELDS } from './hemieFabric';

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
/** A party wall's U-value inputs: its half or whole U, or its resistance, with how the U was read. */
const PARTY_WALL_U_KEYS = ['u_value', 'u_value_whole_wall', 'thermal_resistance_construction',
  'u_value_interpretation', 'u_value_interpreted_value', 'construction_basis'] as const;

/**
 * The keys that hold an element type's entered U-value: a party wall's are its dwelling-side half (or whole) U and
 * resistance; any other type's are the whole element's. A door's "insulated" is taken only with its U-value (HEM:EPC).
 */
export const thermalUKeys = (type: string | undefined): readonly string[] =>
  type === PARTY_WALL ? PARTY_WALL_U_KEYS : ['u_value', 'thermal_resistance_construction', 'is_insulated'];

/**
 * The keys whose meaning changes across the party-wall boundary (half construction on a party wall, whole element on
 * any other): the type's U inputs and its areal heat capacity. A type change into or out of a party wall drops them.
 */
export const partyBoundaryKeys = (type: string | undefined): readonly string[] => [...thermalUKeys(type), 'areal_heat_capacity'];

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
  finite((element.extra_json as Record<string, unknown> | undefined)?.[key]) ?? finite((element as unknown as Record<string, unknown>)[key]);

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
  const typed = u !== undefined || stated(element, 'thermal_resistance_construction') !== undefined
    || (element.type === PARTY_WALL && stated(element, 'u_value_whole_wall') !== undefined);
  // Layers (or an existing wall's rows) a typed U-value set aside: the run takes the typed value,
  // so the element is on U-value, and Layers brings them back (`thermalMethodSwitchPatch`).
  if (setAsideAssemblyEnvelope(extra) || (constructionBands && Array.isArray(extra[WALL_LAYERS_SET_ASIDE_KEY]))) {
    return typed ? 'u_value' : 'calculation';
  }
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
  if (constructionType !== 'external_wall' && constructionType !== 'sheltered_wall') return { more: [], hidden: [] };
  if (method === 'u_value') return { more: ['age_band', 'wall_construction_type', 'retrofit_insulation'], hidden: [] };
  if (method === 'calculation' && (Array.isArray(extra.wall_layers) || parseVulcanAssemblyV1FromExtraJson(extra))) {
    return { more: ['age_band', 'wall_construction_type'], hidden: ['retrofit_insulation'] };
  }
  return { more: [], hidden: [] };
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
  const top: Record<string, unknown> = {};
  const clear = (keys: readonly string[]) => {
    for (const key of keys) {
      delete extra[key];
      if ((element as unknown as Record<string, unknown>)[key] !== undefined) top[key] = undefined;
    }
  };
  const ground = element.type === 'BuildingElementGround';
  const uKeys = thermalUKeys(element.type);
  // A typed U-value over layers set aside (a build-up, or an existing wall's rows) is already the
  // U-value method's: only the layers go. Rows aside go back to the age band, whose rows they are.
  const rowsAside = extra[WALL_LAYERS_SET_ASIDE_KEY];
  if (from === 'calculation' && to === 'band' && Array.isArray(rowsAside)) extra.wall_layers = rowsAside;
  const setAside = extra[ASSEMBLY_SET_ASIDE_KEY] !== undefined || rowsAside !== undefined;
  // The heat capacity and mass distribution the layers wrote go with them (`layerWrittenFields`).
  if (from === 'calculation') clear(to === 'u_value' && setAside ? [ASSEMBLY_SET_ASIDE_KEY, WALL_LAYERS_SET_ASIDE_KEY, ...layerWrittenFields(extra)]
    : ['vulcan_assembly_v1', ASSEMBLY_SET_ASIDE_KEY, WALL_LAYERS_SET_ASIDE_KEY, ...uKeys, ...layerWrittenFields(extra)]);
  // Under Layers the U-value is the layers' result, never typed (UI conventions §4): the typed value
  // goes, and layers it set aside come back. An existing wall's rows set aside come back on Layers
  // or the age band, whose rows they are.
  if (from === 'u_value') {
    clear(uKeys);
    if (to === 'calculation' && extra[ASSEMBLY_SET_ASIDE_KEY] !== undefined) extra.vulcan_assembly_v1 = extra[ASSEMBLY_SET_ASIDE_KEY];
    if (Array.isArray(rowsAside) && !extra.vulcan_assembly_v1) extra.wall_layers = rowsAside;
    delete extra[ASSEMBLY_SET_ASIDE_KEY];
    delete extra[WALL_LAYERS_SET_ASIDE_KEY];
  }
  // A wall's edited layers (`wall_layers`) are HEMIE's rows, which Layers starts from: a U-value replaces them.
  if (from === 'band') clear([...bandOnlyFields(options.constructionType), ...(to === 'calculation' ? [] : ['wall_layers'])]);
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
  return { ...top, extra_json: extra } as Partial<Element>;
}
