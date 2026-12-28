// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { plainMessageError } from '../../lib/jsonTypes';
import { openNoticeLine, openNoticeToCheck, shownValue } from '../../lib/openNoticeLine';
import type { StackFloor } from '../../lib/elementCanvasFloor';
import type { Element } from '../types';
import { calculateDerivedBaseHeight, getElementCanvasFloorZValue } from '../../lib/elementCanvasFloor';
import { GROUND_U_VALUE_MANUAL_KEY } from '../../lib/groundSuspendedFabricSync';
import { A7_TARGET_BUNDLE_ID, targetEngineId } from '../../../../geometry-editor-host/src/schemaPort';
import { DEFAULT_COORDS_KEY, defaultCoordsMarker } from '../../lib/overrideProvenance';
import { nestedField, type ProvenanceTable } from '../../lib/provenance';
import { layerWrittenFields, TYPED_AREAL_HEAT_CAPACITY_KEY } from '../../lib/assemblyAppliedUi';
import { PINNED_FHS_TEMPLATE, templateBatterySeed, templateFabricSeed, templateFanSeed, templateServiceSeed } from '../../lib/templateClasses';
import { onlyHeatSourceName } from '../../components/systemEditorUtils';
import { resolveFieldLabelContent } from '../../lib/schemaDescriptionOverrides';
import { bayFloorGround, getHemieBundle } from '../../lib/hemieBundles';
import { profileInOrder, readProfiledLineFace, type ProfilePoint } from '../../lib/profileLineFace';
import { assemblySourceValuesFor, fabricPresetSourceFor } from '../../lib/fieldDefault';
import { hasFabricPresetRules, type FabricPreset } from '../../lib/fabricPreset';
import type { ArealHeatCapacityInput } from '../../../../geometry-editor-host/src/schemaPort';
import { classifyOpaqueFabricVariant, classifyOpaqueFabricVariantFromElement } from '../../lib/opaqueFabricVariant';
import { notPitchedRoofPatch } from '../../lib/shapeUtils';

export type UValueInterpretation = 'whole_wall' | 'half_construction';
export type CsvMigrationIssue = { elementId: string; elementName: string; value: number; code: 'CSV_U_VALUE_MEANING_REQUIRED' };

/** Import records established source meaning; only unresolved or changed evidence needs review. */
export function csvMigrationIssues(elements: readonly Element[], sourceCsvVersion = 3): CsvMigrationIssue[] {
  return elements.flatMap(element => {
    const extra = element.extra_json;
    if (element.type !== 'BuildingElementPartyWall' || typeof extra?.u_value !== 'number') return [];
    const reviewedValueChanged = sourceCsvVersion < 3 && extra.u_value_interpreted_value !== undefined && extra.u_value_interpreted_value !== extra.u_value;
    if (!reviewedValueChanged && (extra.u_value_interpretation === 'whole_wall' || extra.u_value_interpretation === 'half_construction')) return [];
    return [{ elementId: element.id, elementName: element.name, value: extra.u_value, code: 'CSV_U_VALUE_MEANING_REQUIRED' as const }];
  });
}

/** Explicit review, separate from changing a number or validating calculation readiness. */
export function resolveCsvUValueMeaning(element: Element, meaning: UValueInterpretation): Element {
  if (meaning !== 'whole_wall' && meaning !== 'half_construction') throw new Error('Choose a known U-value meaning; unknown remains unresolved.');
  if (element.type !== 'BuildingElementPartyWall' || typeof element.extra_json?.u_value !== 'number') throw new Error('This element has no legacy party-wall U-value to interpret.');
  return { ...element, extra_json: { ...element.extra_json, u_value_interpretation: meaning, u_value_interpreted_value: element.extra_json.u_value,
    ...(meaning === 'whole_wall' ? { u_value_whole_wall: element.extra_json.u_value_whole_wall ?? element.extra_json.u_value } : {}),
  } };
}

/** The sentence for party walls whose U-value meaning is not chosen: it shows where the save or the Scenarios list
 * names the reason, so it says what to do and carries no code. */
export function csvUValueMeaningMessage(elementNames: readonly string[]): string {
  return `${elementNames.join(', ')} ${elementNames.length === 1 ? 'has' : 'have'} a U-value from an older version of Vulcan. Save the model in Geometry and choose what the U-value covers.`;
}

/** Throws an error with the plain sentence; its `code` (CSV_U_VALUE_MEANING_REQUIRED) is for callers. */
export function assertCsvMigrationResolved(elements: readonly Element[], sourceCsvVersion = 3): void {
  const issues = csvMigrationIssues(elements, sourceCsvVersion);
  if (issues.length) {
    throw Object.assign(plainMessageError(csvUValueMeaningMessage(issues.map(issue => issue.elementName)), { messageId: 'csv_u_value_meaning' }),
      { code: 'CSV_U_VALUE_MEANING_REQUIRED' as const });
  }
}

/** Resolve source provenance at import, never from the currently selected calculation target.
 * Historical unpinned v1/v2 files used the Rust contract: corpus.rs converts their U
 * into construction resistance passed to PartyWall::new (wall layers before cavity).
 */
export function normalizeCsvConstructionProvenance(
  elements: readonly Element[],
  source?: { csvVersion: number; targetBundleId?: string },
): Element[] {
  const establishedRustMeaning = (source?.targetBundleId !== undefined && targetEngineId(source.targetBundleId) === A7_TARGET_BUNDLE_ID)
    || (source?.targetBundleId === undefined && source !== undefined && source.csvVersion < 3);
  return elements.map(original => {
    let element = original;
    const originalExtra = element.extra_json;
    if (establishedRustMeaning && element.type === 'BuildingElementPartyWall'
      && typeof originalExtra?.u_value === 'number' && Number.isFinite(originalExtra.u_value)
      && originalExtra.u_value_interpretation === undefined
      && originalExtra.u_value_interpreted_value === undefined
      && originalExtra.u_value_whole_wall === undefined
      && originalExtra.construction_basis !== 'full') {
      element = { ...element, extra_json: { ...originalExtra,
        u_value_interpretation: 'half_construction', u_value_interpreted_value: originalExtra.u_value,
      } };
    }
    if (element.type !== 'BuildingElementPartyWall' && element.type !== 'BuildingElementAdjacentConditionedSpace') return element;
    const extra = element.extra_json;
    const raw = extra?.vulcan_assembly_v1;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return element;
    const assembly = raw as Record<string, unknown>;
    const snapshot = assembly.assemblySnapshot as { elementMode?: unknown } | undefined;
    if (assembly.schemaVersion !== 1 || snapshot?.elementMode !== element.type) return element;
    const unchangedU = typeof assembly.correctedU_W_m2K === 'number' && extra?.u_value === assembly.correctedU_W_m2K
      && (extra.u_value_interpreted_value === undefined || extra.u_value_interpreted_value === extra.u_value)
      && extra.construction_basis !== 'full';
    const unchangedR = typeof assembly.thermalResistanceConstruction_m2K_W === 'number' && extra?.thermal_resistance_construction === assembly.thermalResistanceConstruction_m2K_W;
    return { ...element, extra_json: { ...extra,
      ...(unchangedU && element.type === 'BuildingElementPartyWall' && extra?.u_value_interpretation === undefined ? { u_value_interpretation: 'half_construction', u_value_interpreted_value: extra.u_value } : {}),
      ...(unchangedR && extra?.construction_basis === undefined ? { construction_basis: 'half' } : {}),
    } };
  });
}

/** Saves before the ECaaS bare-id fix wrote heat pump `product_reference` as `ProductType:id`.
 * Rewrite only when `_pcdb.productID` vouches for the digits; anything else is left for the
 * submit guard. Returns the same array when nothing changed. */
export function upgradePcdbProductReferences(elements: readonly Element[]): Element[] {
  let changed = false;
  const result = elements.map(element => {
    const extra = element.extra_json;
    const pcdb = extra?._pcdb as { productID?: unknown } | undefined;
    if (element.type !== 'System' || !pcdb || pcdb.productID === undefined) return element;
    const productID = String(pcdb.productID).trim();
    let upgraded = false;
    const next = JSON.parse(JSON.stringify(extra), (key, value) => {
      const digits = key === 'product_reference' && typeof value === 'string' ? /^[A-Za-z]+:(\d+)$/.exec(value)?.[1] : undefined;
      if (digits === undefined || digits !== productID) return value;
      upgraded = true;
      return digits;
    });
    if (!upgraded) return element;
    changed = true;
    return { ...element, extra_json: next };
  });
  return changed ? result : (elements as Element[]);
}

/** Underfloor heating a radiator or fan coil line was changed to before the editor gave it the
 * default outline: a rectangle 0.2 m wide along the old line (`convertShapeCoordinates`), longer than it is wide, so it ran
 * with the strip's area, about 0.2 m² per metre of radiator. No assessor draws underfloor heating
 * that narrow, so it is not drawn. */
function isRadiatorStrip(element: Element): boolean {
  const points = element.coordinates ?? [];
  if (element.type !== 'WetEmitter' || element.subcategory !== 'ufh' || points.length !== 4) return false;
  const side = (i: number) => ({ x: points[(i + 1) % 4]!.x - points[i]!.x, y: points[(i + 1) % 4]!.y - points[i]!.y });
  const length = (v: { x: number; y: number }) => Math.hypot(v.x, v.y);
  const [along, across, back, up] = [0, 1, 2, 3].map(side) as [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }, { x: number; y: number }];
  // The CSV writes coords to 3 decimals.
  return Math.abs(length(across) - 0.2) < 0.003 && Math.abs(length(up) - 0.2) < 0.003
    && Math.abs(length(along) - length(back)) < 0.003 && length(along) > 0.2 + 0.003
    && Math.abs(along.x * across.x + along.y * across.y) < 0.003 * length(along);
}

/** Saves from before the editor marked the line it gives a radiator added from its heating system
 * (`_default_coords`): that line is 1 m long, from 0.75 m to 1.75 m along x from the system's point.
 * One still there with more than one unit and no stated length took its length as 1 m × units, so
 * it gets the mark and takes the length when not drawn; with one unit the line's 1 m is a plausible
 * radiator and the file is left as it is, as is one moved or resized. Underfloor heating still on
 * the strip an older radiator change gave it (`isRadiatorStrip`) gets the mark too, so the converter
 * asks for its outline (E_UFH_NOT_DRAWN). Returns the elements changed and a notice line each. */
export function markAddedEmitterLines(elements: readonly Element[]): { changed: Record<string, Element>; lines: string[] } {
  const systems = new Map(elements.flatMap((element) => element.type === 'System' ? [[element.name, element.coordinates?.[0]] as const] : []));
  const changed: Record<string, Element> = {};
  const lines: string[] = [];
  for (const element of elements) {
    if (element.extra_json?.[DEFAULT_COORDS_KEY] === undefined && isRadiatorStrip(element)) {
      changed[element.id] = { ...element, extra_json: { ...element.extra_json, ...defaultCoordsMarker(element.coordinates) } };
      lines.push(openNoticeLine({ what: `${element.name} outline`, after: 'not drawn', why: 'it is still the 0.2 m wide strip that an older version of Vulcan made from a radiator line' }));
      continue;
    }
    if (element.type !== 'WetEmitter' || element.subcategory !== 'radiator' || !((element.unit_number ?? 1) > 1)
      || element.extra_json?.length !== undefined || element.extra_json?.[DEFAULT_COORDS_KEY] !== undefined) continue;
    const at = systems.get(element.space_heat_system ?? '');
    const [a, b, ...rest] = element.coordinates ?? [];
    const near = (p: { x: number; y: number; z: number } | undefined, dx: number) => !!p && !!at
      && Math.abs(p.x - at.x - dx) < 0.0015 && Math.abs(p.y - at.y) < 0.0015 && p.z === at.z;
    if (rest.length || !near(a, 0.75) || !near(b, 1.75)) continue;
    changed[element.id] = { ...element, extra_json: { ...element.extra_json, ...defaultCoordsMarker(element.coordinates) } };
    lines.push(openNoticeLine({ what: `${element.name} line`, after: 'not drawn', why: 'it is still the 1 m line it was added with, so it takes the radiator length' }));
  }
  return { changed, lines };
}

/** A flat surface or a line saved as an unheated pitched roof (`notPitchedRoofPatch`): its panel has
 * no control to clear the Yes and the editor refuses it, so open makes it No. Returns the elements
 * changed and a notice line each. */
export function flatRoofFlagsOnOpen(elements: readonly Element[]): { changed: Record<string, Element>; lines: string[] } {
  const changed: Record<string, Element> = {};
  const lines: string[] = [];
  for (const element of elements) {
    const patch = notPitchedRoofPatch(element);
    if (patch.is_unheated_pitched_roof === undefined) continue;
    changed[element.id] = { ...element, ...patch } as Element;
    lines.push(openNoticeLine({ what: `${element.name} unheated pitched roof`, before: shownValue(true), after: shownValue(false),
      why: 'a surface that is not sloped is never a pitched roof' }));
  }
  return { changed, lines };
}

/** A wall edge Vulcan drew on a roof part (a gable, a wall to the loft) saved with points at one t: an
 * earlier `roomGable` rounded t without `profileInOrder`, so a ridge at the max ceiling height kept
 * three points there and the run stopped on the wall's shape. Open puts the points in order as the
 * draw now does. A wall the assessor shaped cannot hold this: the wall shape rows refuse it. Returns
 * the elements changed and a notice line each. */
export function roofWallShapesOnOpen(elements: readonly Element[]): { changed: Record<string, Element>; lines: string[] } {
  const changed: Record<string, Element> = {};
  const lines: string[] = [];
  const inOrder = (points: ProfilePoint[]) => points.every((q, i) => i === 0 || q.t > points[i - 1]!.t);
  for (const element of elements) {
    const face = getHemieBundle(element)?.kind === 'roof' ? readProfiledLineFace(element.extra_json) : null;
    if (!face || (inOrder(face.top_profile) && inOrder(face.bottom_profile))) continue;
    const [top, bottom] = [profileInOrder(face.top_profile, 5), profileInOrder(face.bottom_profile, 5)];
    const geometryFace = element.extra_json!.geometry_face as Record<string, unknown>;
    changed[element.id] = { ...element, extra_json: { ...element.extra_json, geometry_face: { ...geometryFace, top_profile: top, bottom_profile: bottom } } } as Element;
    for (const [label, from, to] of [['top', face.top_profile, top], ['bottom', face.bottom_profile, bottom]] as const) {
      if (inOrder(from)) continue;
      const repeats = from.length - to.length;
      lines.push(openNoticeLine({ what: `${element.name} ${label} edge`, after: `without ${repeats} repeated ${repeats === 1 ? 'point' : 'points'}`,
        why: 'an earlier version saved them at one place along the wall' }));
    }
  }
  return { changed, lines };
}

/** The areal heat capacity the Standard External Wall preset gave a wall until 25 Nov 2026 (J/m²·K). */
const OLD_WALL_PRESET_HEAT_CAPACITY = 19000;
/** The class an FHS open or save fits that number to: it is below every class on both scales. */
const OLD_WALL_PRESET_FITTED_CLASS = 'Very light';
/** UI-only mark that Save writes on every wall drawn from the Standard External Wall preset
 * (markWallPresetHeatCapacityChecked): its heat capacity is the assessor's from then on, so open
 * clears the old preset value once per saved model, not each time. */
export const WALL_PRESET_HEAT_CAPACITY_CHECKED_KEY = '_wall_preset_heat_capacity_checked';

/** Whether this saved extra_json still holds the heat capacity of the old Standard External Wall
 * preset: the wall carries the preset's mark and the preset's value, as a number, as text, or as
 * the class FHS fits it to (alignedArealHeatCapacity). Any other value, or one on a wall not
 * drawn from the preset, is the user's. A value that a build-up wrote and that still holds it
 * (layerWrittenFields: applied, or set aside under a typed U-value) is the layers', not the preset's.
 * A wall saved with WALL_PRESET_HEAT_CAPACITY_CHECKED_KEY holds the assessor's value. */
export function holdsOldWallPresetHeatCapacity(extra: unknown): boolean {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return false;
  const record = extra as Record<string, unknown>;
  if (record[WALL_PRESET_HEAT_CAPACITY_CHECKED_KEY] === true) return false;
  if (layerWrittenFields(record).includes('areal_heat_capacity')) return false;
  const value = record.areal_heat_capacity;
  return record._element_preset === 'standard_external_wall' && (value === OLD_WALL_PRESET_HEAT_CAPACITY
    || value === OLD_WALL_PRESET_FITTED_CLASS
    || (typeof value === 'string' && value.trim() !== '' && Number(value) === OLD_WALL_PRESET_HEAT_CAPACITY));
}

/** Saves from walls drawn from the Standard External Wall preset before 25 Nov 2026: open clears
 * the preset's heat capacity (holdsOldWallPresetHeatCapacity) and the number a target switch set
 * aside for it, so the wall takes the default class on FHS and HEM:EPC asks the assessor for it.
 * Run by the load after its baseline, so the opened model is unsaved and Save writes it. Returns
 * the elements changed and a notice line each. */
export function wallPresetHeatCapacityOnOpen(elements: readonly Element[]): { changed: Record<string, Element>; lines: string[]; lineOf: Record<string, string> } {
  const changed: Record<string, Element> = {};
  const lineOf: Record<string, string> = {};
  for (const element of elements) {
    if (!holdsOldWallPresetHeatCapacity(element.extra_json)) continue;
    const extra: Record<string, unknown> = { ...element.extra_json };
    delete extra.areal_heat_capacity;
    const typed = extra[TYPED_AREAL_HEAT_CAPACITY_KEY] as { value?: unknown } | undefined;
    if (typed?.value === OLD_WALL_PRESET_HEAT_CAPACITY) delete extra[TYPED_AREAL_HEAT_CAPACITY_KEY];
    changed[element.id] = { ...element, extra_json: extra } as Element;
    lineOf[element.id] = openNoticeLine({ what: `${element.name} heat capacity per area`, after: 'blank', why: 'the Standard External Wall preset set it, and it is too low for a wall' });
  }
  return { changed, lines: Object.values(lineOf), lineOf };
}

/** The radiator circuit thermal mass (kWh/K) the defaults template held until each radiator took
 * its own: the mass of HEM's demo radiators (`data/defaults/defaults_template.json`, `zone 1 radiators`). */
export const TEMPLATE_CIRCUIT_THERMAL_MASS = 0.14;

const wetCircuits = (element: Element): Record<string, Record<string, unknown>> | undefined => {
  const circuits = element.type === 'System' ? element.extra_json?.SpaceHeatSystem : undefined;
  if (!circuits || typeof circuits !== 'object' || Array.isArray(circuits)) return undefined;
  const wet = Object.entries(circuits as Record<string, unknown>).filter(([, circuit]) => (circuit as Record<string, unknown> | null)?.type === 'WetDistribution');
  return wet.length ? circuits as Record<string, Record<string, unknown>> : undefined;
};

/** A Systems row with the defaults template's radiator circuit copied into it holds its thermal
 * mass, with no source, and open removes it: HEM adds a circuit's thermal mass to its radiators', so
 * it counts them twice. A value the assessor typed stays (`provenance`).
 * Run by the load after its baseline. Returns the elements changed and a notice line each. */
export function templateCircuitThermalMassOnOpen(
  elements: readonly Element[],
  provenance: ProvenanceTable,
): { changed: Record<string, Element>; lines: string[] } {
  const changed: Record<string, Element> = {};
  const lines: string[] = [];
  for (const element of elements) {
    const circuits = wetCircuits(element);
    if (!circuits) continue;
    let next: Record<string, unknown> | undefined;
    for (const [name, system] of Object.entries(circuits)) {
      if (system?.type !== 'WetDistribution' || system.thermal_mass !== TEMPLATE_CIRCUIT_THERMAL_MASS
        || provenance[element.id]?.[nestedField('SpaceHeatSystem', name, 'thermal_mass')] === 'user') continue;
      const rest = { ...system };
      delete rest.thermal_mass;
      next = { ...(next ?? circuits), [name]: rest };
      lines.push(openNoticeLine({
        what: `${Object.keys(circuits).length > 1 ? `${element.name} ${name}` : element.name} thermal mass`,
        before: `${TEMPLATE_CIRCUIT_THERMAL_MASS} kWh/K`,
        after: 'blank',
        why: "HEM adds the circuit's value to the radiators' own mass, so the radiators were counted twice",
      }));
    }
    if (next) changed[element.id] = { ...element, extra_json: { ...element.extra_json, SpaceHeatSystem: next } } as Element;
  }
  return { changed, lines };
}

/** Every wall drawn from the Standard External Wall preset with the mark that its heat capacity
 * is the assessor's (WALL_PRESET_HEAT_CAPACITY_CHECKED_KEY). Save writes it: by then open has run
 * wallPresetHeatCapacityOnOpen on the model, or the wall was drawn after the preset lost its
 * value. Returns the same map when nothing changes. */
export function markWallPresetHeatCapacityChecked<T extends Element>(elementsById: Record<string, T>): Record<string, T> {
  let changed = false;
  const result = Object.fromEntries(Object.entries(elementsById).map(([id, element]) => {
    const extra = element.extra_json;
    if (extra?._element_preset !== 'standard_external_wall' || extra[WALL_PRESET_HEAT_CAPACITY_CHECKED_KEY] === true) return [id, element];
    changed = true;
    return [id, { ...element, extra_json: { ...extra, [WALL_PRESET_HEAT_CAPACITY_CHECKED_KEY]: true } }];
  }));
  return changed ? result : elementsById;
}

/** Saves from before an applied assembly's ground U-value carried the manual mark. With
 * construction bands (an existing building) that U-value is stated, over the age band, so it gets
 * the mark. Every other stored U-value stays as the file states it: the editor computes nothing
 * here, and the converter derives a U-value only for a floor that states none. Returns the same
 * array when nothing changed. */
export function markAssemblyGroundUValuesStated(elements: readonly Element[], constructionBands: boolean): Element[] {
  if (!constructionBands) return elements as Element[];
  let changed = false;
  const result = elements.map((element) => {
    const extra = element.extra_json;
    if (element.type !== 'BuildingElementGround' || typeof extra?.u_value !== 'number' || extra[GROUND_U_VALUE_MANUAL_KEY] === true || extra.vulcan_assembly_v1 === undefined) return element;
    changed = true;
    return { ...element, extra_json: { ...extra, [GROUND_U_VALUE_MANUAL_KEY]: true } };
  });
  return changed ? result : (elements as Element[]);
}

/** Saves from before ducts started at the unit's height in metres: a duct drawn from a unit on
 * storey s started at z = s, the unit's storey index (0 on the ground floor, which still moves
 * when its base is typed or its walls stand above 0). When both ends sit at exactly s and that
 * storey's base height is not s, both ends move to the base height, so the duct meets the unit
 * again. Length is unchanged, so HEM output is too. Sloped ducts are left alone (Snap fixes them).
 * `effectiveFloors` come from `withEffectiveStoreyHeights`. Returns the same array when nothing changed. */
export function liftStoreyIndexDuctsToMetres(elements: readonly Element[], effectiveFloors: StackFloor[]): Element[] {
  const unitStorey = new Map<string, number | undefined>();
  for (const el of elements) {
    if (el.type !== 'MechanicalVentilation') continue;
    const name = el.name.trim();
    // An ambiguous name has no single unit to follow.
    unitStorey.set(name, unitStorey.has(name) ? undefined : getElementCanvasFloorZValue(el, effectiveFloors));
  }
  let changed = false;
  const result = elements.map((element) => {
    if (element.type !== 'MechanicalVentilationDuctwork' || element.coordinates?.length !== 2) return element;
    const storey = unitStorey.get(element.parent_element?.trim() ?? '');
    if (storey === undefined || !element.coordinates.every((p) => p.z === storey)) return element;
    const base = calculateDerivedBaseHeight(storey, effectiveFloors);
    // Storey 0 moves only when its base is typed or its walls stand above 0
    // (calculateDerivedBaseHeight). Unresolved heights put every other storey at 0: leave the duct
    // until they resolve.
    if (base === storey || (storey > 0 && base <= 0) || (storey < 0 && base >= 0)) return element;
    changed = true;
    return { ...element, coordinates: element.coordinates.map((p) => ({ ...p, z: base })) };
  });
  return changed ? result : (elements as Element[]);
}

/** The labels of the fabric values a saved model took from the defaults template. */
const TEMPLATE_FABRIC_LABELS: Readonly<Record<string, string>> = {
  u_value: 'U-value', colour: 'colour', areal_heat_capacity: 'heat capacity', mass_distribution_class: 'mass distribution',
  g_value: 'g-value', thermal_resistance_floor_construction: 'floor construction resistance',
  psi_wall_floor_junc: 'wall to floor junction psi', thermal_resist_walls_base: 'basement wall resistance',
  party_wall_cavity_type: 'party wall cavity', thermal_resistance_unconditioned_space: 'unheated space resistance',
  internal_diameter_mm: 'internal diameter', external_diameter_mm: 'external diameter', insulation_thickness_mm: 'insulation thickness',
  insulation_thermal_conductivity: 'insulation thermal conductivity', surface_reflectivity: 'reflective surface', reflective: 'reflective surface',
  n: 'exponent', frac_convective: 'convective fraction', thermal_mass: 'thermal mass', thermal_mass_per_m: 'thermal mass per metre',
  SFP: 'specific fan power', design_outdoor_air_flow_rate: 'design outdoor air flow rate', measured_fan_power: 'fan power',
  measured_air_flow_rate: 'air flow rate', mvhr_eff: 'heat recovery efficiency', mvhr_location: 'unit location',
  minimum_charge_rate_one_way_trip: 'minimum charge rate', maximum_charge_rate_one_way_trip: 'maximum charge rate',
  maximum_discharge_rate_one_way_trip: 'maximum discharge rate',
};
/** The unit a pipe's or duct's value takes in the open notice. */
const TEMPLATE_FIELD_UNITS: Readonly<Record<string, string>> = {
  internal_diameter_mm: ' mm', external_diameter_mm: ' mm', insulation_thickness_mm: ' mm', insulation_thermal_conductivity: ' W/m·K',
  thermal_mass: ' kWh/K', thermal_mass_per_m: ' kWh/K/m',
  SFP: ' W/(l/s)', design_outdoor_air_flow_rate: ' m³/h', measured_fan_power: ' W', measured_air_flow_rate: ' m³/h',
  minimum_charge_rate_one_way_trip: ' kW', maximum_charge_rate_one_way_trip: ' kW', maximum_discharge_rate_one_way_trip: ' kW',
};

/**
 * The values the converter gave a HEM:FHS radiator with no type before it asked for one (Vulcan up
 * to the release of 1 December 2026): exponent 1.34 and convective fraction 0.7, and 51.8 kJ/K of
 * thermal mass a radiator, the notional dwelling's radiators' (vulcan-model-transform
 * `RADIATOR_THERMAL_MASS`), per metre of a radiator that states its length.
 */
const RADIATOR_RAN_WITH = { n: 1.34, frac_convective: 0.7, thermal_mass: 51.8 / 3600 } as const;

/**
 * A radiator copied from the sample model: c per metre 0.0112 beside thermal mass per metre 0.019
 * kWh/K/m. The release's editor removed that thermal mass on open (`clearUnsourcedRadiatorThermalMass`,
 * b6e69aa05), so the radiator ran with 51.8 kJ/K over its length: that value replaces it.
 */
function holdsSampleRadiatorMass(row: Record<string, unknown>, extra: Record<string, unknown>): boolean {
  return (row.c_per_m ?? extra.c_per_m) === 0.0112 && (row.thermal_mass_per_m ?? extra.thermal_mass_per_m) === 0.019;
}

/**
 * The values a saved radiator with no type ran with that it does not state, as that converter
 * gave them: a radiator then ran from its own output (c per metre and length, or c, or the output
 * at ΔT50) with those values for the rest. A radiator that could not run then (no output, or c per
 * metre without a length) takes none: its type is asked.
 */
function radiatorRanWith(row: Record<string, unknown>, extra: Record<string, unknown>): Record<string, number> {
  // The editor keeps a Wet Emitter's values in extra_json. That converter read a number, and the
  // output at ΔT50 also as text.
  const value = (key: string) => row[key] ?? extra[key];
  const number = (key: string) => { const v = value(key); return typeof v === 'number' && Number.isFinite(v) ? v : undefined; };
  const text = value('heat_output_dt50');
  if (value('product_id') !== undefined && value('product_id') !== '' && value('product_id') !== null) return {};
  const { n, frac_convective, thermal_mass } = RADIATOR_RAN_WITH;
  const length = number('length');
  if (number('c_per_m') !== undefined || length !== undefined) {
    return number('c_per_m') !== undefined && length !== undefined && length > 0
      ? { n, frac_convective, thermal_mass_per_m: thermal_mass / length } : {};
  }
  const ownN = value('n') === undefined || value('n') === '' || value('n') === null ? n : number('n');
  const output = typeof text === 'string' && text.trim() !== '' && Number.isFinite(Number(text)) ? Number(text) : number('heat_output_dt50');
  const runs = number('c') !== undefined || (output !== undefined && output > 0 && ownN !== undefined && ownN > 0);
  return runs ? { n, frac_convective, thermal_mass } : {};
}

/**
 * HEM:FHS asks for each element's fabric values: the defaults template no longer gives them. A
 * saved model whose element states none ran with the pinned template's values
 * (`templateFabricSeed`), so open writes them in and the results do not change. One line for the
 * elements given the same values, each value beside its field; the open notice gives the reason
 * once. A value the element states, or its build-up or fabric preset gives (`heldElsewhere`), is
 * kept. A ground floor takes the U-value and the construction resistance only as a pair, a party
 * wall that states its resistance takes no U-value, and only a basement floor takes a basement
 * wall resistance, as the converter took them. A bay floor over a ground floor takes the ground
 * floor's. A radiator with no type takes the values it ran with then (radiatorRanWith). A new
 * model has no file and is asked.
 */
export function templateFabricOnOpen(
  elements: readonly Element[],
  heldElsewhere: (element: Element) => ReadonlySet<string>,
  partyWallUByCavity = false,
): { changed: Record<string, Element>; lines: string[]; count: number } {
  const changed: Record<string, Element> = {};
  const groups = new Map<string, { names: string[]; added: [string, unknown][]; was: Record<string, unknown> }>();
  let count = 0;
  // Only an MVHR unit's ducts took the template's duct (the converter builds no other).
  const mvhrUnits = new Set(elements.flatMap((element) => element?.type === 'MechanicalVentilation'
    && ((element as { vent_type?: unknown }).vent_type ?? element.extra_json?.vent_type) === 'MVHR' ? [element.name] : []));
  for (const element of elements) {
    if (!element || element.isPlaceholder) continue;
    // A bay floor over a ground floor ran with, and takes, the ground floor's construction
    // (bayFloorConstruction): the ground floor's write-in reaches it.
    if (bayFloorGround(element, elements as Element[])) continue;
    const row = element as unknown as Record<string, unknown>;
    const extra = (element.extra_json ?? {}) as Record<string, unknown>;
    const variant = element.type === 'BuildingElementOpaque'
      ? classifyOpaqueFabricVariantFromElement(row)
      : undefined;
    // A drawn primary pipe and an MVHR unit's duct took the template's size and insulation.
    const seed = element.type === 'WaterPipework' ? (String(row.pipework_type ?? '').trim().toLowerCase() === 'primary' ? templateServiceSeed('pipe') : {})
      : element.type === 'MechanicalVentilationDuctwork' ? (mvhrUnits.has(String(row.parent_element ?? '').trim()) ? templateServiceSeed('duct') : {})
      // A radiator with no type ran with the converter's values of then (radiatorRanWith).
      : element.type === 'WetEmitter' ? (element.subcategory === 'radiator' ? radiatorRanWith(row, extra) : {})
      // A fan took its vent type's template unit; a battery the template's charge rates.
      : element.type === 'MechanicalVentilation' ? templateFanSeed(row.vent_type ?? extra.vent_type)
      : element.type === 'ElectricBattery' ? templateBatterySeed()
      : templateFabricSeed(element.type, classifyOpaqueFabricVariant, variant);
    if (Object.keys(seed).length === 0) continue;
    const elsewhere = heldElsewhere(element);
    // The sample's radiator thermal mass is replaced by the one the release's editor ran with.
    const replaced = element.type === 'WetEmitter' && element.subcategory === 'radiator' && Object.keys(seed).length > 0
      && holdsSampleRadiatorMass(row, extra) ? 'thermal_mass_per_m' : undefined;
    const stated = (field: string) => field !== replaced && ((row[field] !== undefined && row[field] !== '' && row[field] !== null)
      || (extra[field] !== undefined && extra[field] !== '' && extra[field] !== null) || elsewhere.has(field));
    // The converter gives a window its security risk (`securityRisksOnOpen` lists one that changes).
    const skip = new Set<string>(['security_risk']);
    if (element.type === 'BuildingElementGround'
      && (stated('u_value') || stated('thermal_resistance_floor_construction'))) skip.add('u_value').add('thermal_resistance_floor_construction');
    // A party wall takes no U-value where it states its resistance, nor, on a target that reads the
    // cavity (partyWallUByCavity), for a cavity that lets no heat through (the converter's
    // `LINED_PARTY_WALL_CAVITIES`).
    const cavity = String(row.party_wall_cavity_type ?? extra.party_wall_cavity_type ?? seed.party_wall_cavity_type ?? '');
    // Any element that states its resistance or whole-wall U-value takes no U-value (the converter's
    // `alternative`).
    if (stated('thermal_resistance_construction') || stated('u_value_whole_wall')
      || (element.type === 'BuildingElementPartyWall' && partyWallUByCavity && !['filled_unsealed', 'unfilled_sealed', 'unfilled_unsealed'].includes(cavity))) skip.add('u_value');
    // The converter derives a basement's wall resistance from walls drawn below ground in its zone;
    // the template's took part only where none were drawn.
    if (!/basement/i.test(String(row.floor_type ?? extra.floor_type ?? ''))
      || elements.some(other => other?.zoneId === element.zoneId && other.type === 'BuildingElementOpaque'
        && Number(other.base_height) < 0)) skip.add('thermal_resist_walls_base');
    // A duct that states its perimeter is rectangular: it took no diameters (the converter's `duct_facts`).
    if (stated('duct_perimeter_mm')) skip.add('internal_diameter_mm').add('external_diameter_mm');
    // A fan that states its specific fan power took no fan power and air flow rate (the converter
    // keeps one of the two).
    if (element.type === 'MechanicalVentilation' && stated('SFP')) skip.add('measured_fan_power').add('measured_air_flow_rate');
    const added = Object.entries(seed).filter(([field]) => !skip.has(field) && !stated(field));
    if (added.length === 0) continue;
    // The template's partition values are for the whole construction; a stated value without a
    // basis reads as half of it (the converter's `map_partition`).
    const basis = element.type === 'BuildingElementAdjacentConditionedSpace' && !stated('construction_basis')
      ? { construction_basis: 'full' } : {};
    const written = { ...element, extra_json: { ...extra, ...Object.fromEntries(added), ...basis } } as Element;
    // The template's party-wall U-value went to HEM as the wall's U-value: half_construction
    // (the converter's `map_divided_opening_half_partition_element` keeps it as stated).
    changed[element.id] = element.type === 'BuildingElementPartyWall' && added.some(([field]) => field === 'u_value')
      ? resolveCsvUValueMeaning(written, 'half_construction') : written;
    count += added.length;
    // A replaced value shows the one the file held.
    const was = replaced && added.some(([field]) => field === replaced) ? { [replaced]: extra[replaced] } : {};
    const key = JSON.stringify([added, was]);
    const group = groups.get(key);
    if (group) group.names.push(element.name);
    else groups.set(key, { names: [element.name], added, was });
  }
  const lines = [...groups.values()].map(({ names, added, was }) =>
    `${names.join(', ')}: ${added.map(([field, value]) => `${TEMPLATE_FABRIC_LABELS[field] ?? field} ${shownNumber(value)}${TEMPLATE_FIELD_UNITS[field] ?? ''}${field in was ? ` (was ${shownNumber(was[field])}${TEMPLATE_FIELD_UNITS[field] ?? ''})` : ''}`).join(', ')}`);
  return { changed, lines, count };
}

/** A value in the notice: a number to 4 significant figures (a radiator's thermal mass per metre). */
const shownNumber = (value: unknown) => typeof value === 'number' && !Number.isInteger(value) ? String(Number(value.toPrecision(4))) : shownValue(value);

/**
 * templateFabricOnOpen over a loaded model: what each element's build-up or fabric preset gives
 * stays theirs. A model with a fabric preset waits for the preset rules (the WASM): without them
 * open cannot tell what the preset holds, so it writes nothing until they arrive (loadFromCSV).
 */
export function templateFabricFillOnOpen(
  elements: readonly Element[],
  preset: FabricPreset | null,
  arealHeatCapacity: ArealHeatCapacityInput,
  partyWallUByCavity = false,
): { changed: Record<string, Element>; lines: string[]; count: number } {
  if (preset && !hasFabricPresetRules()) return { changed: {}, lines: [], count: 0 };
  return templateFabricOnOpen(elements, (element) => new Set([
    ...Object.keys(assemblySourceValuesFor(element, arealHeatCapacity)),
    ...Object.keys(fabricPresetSourceFor(element, preset)?.values ?? {}),
  ]), partyWallUByCavity);
}

/** The old library circuit preset's demo values, which saves copied onto circuits (HEM's demo
 * circuit: 55 °C, 10 K, variable flow 3 to 18 l/min, class 2 at -4/20/30). */
const OLD_CIRCUIT_PRESET: Readonly<Record<string, unknown>> = {
  design_flow_temp: 55, temp_diff_emit_dsgn: 10, variable_flow: true, min_flow_rate: 3, max_flow_rate: 18,
  ecodesign_controller: { ecodesign_control_class: 2, min_outdoor_temp: -4, max_outdoor_temp: 20, min_flow_temp: 30 },
};

/**
 * A HEM:FHS circuit from the `wet_distribution` preset that holds all of the old preset's demo
 * values (OLD_CIRCUIT_PRESET) loses them on open: the circuit then takes the values of its heat
 * source's type and asks for its design flow temperature. A value the assessor typed stays
 * (`provenance`). One notice line per circuit.
 */
export function oldCircuitPresetValuesOnOpen(
  elements: readonly Element[],
  provenance: ProvenanceTable,
): { changed: Record<string, Element>; lines: string[] } {
  const changed: Record<string, Element> = {};
  const lines: string[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  for (const element of elements) {
    if (!element || (element as { system_preset?: string }).system_preset !== 'wet_distribution') continue;
    const circuits = wetCircuits(element);
    if (!circuits) continue;
    let next: Record<string, unknown> | undefined;
    for (const [name, system] of Object.entries(circuits)) {
      if (system?.type !== 'WetDistribution') continue;
      const fields = Object.keys(OLD_CIRCUIT_PRESET);
      if (!fields.every((field) => same(system[field], OLD_CIRCUIT_PRESET[field])
        && provenance[element.id]?.[nestedField('SpaceHeatSystem', name, field)] !== 'user')) continue;
      const rest = { ...system };
      for (const field of fields) delete rest[field];
      next = { ...(next ?? circuits), [name]: rest };
      lines.push(openNoticeLine({
        what: `${element.name} design flow temperature, flow and controller`,
        before: '55 °C, variable 3 to 18 l/min, class 2',
        after: 'blank',
        why: 'they were a sample preset\'s values. Enter the design flow temperature',
      }));
    }
    if (next) changed[element.id] = { ...element, extra_json: { ...element.extra_json, SpaceHeatSystem: next } } as Element;
  }
  return { changed, lines };
}

/**
 * The weather compensation a HEM:FHS heat pump circuit with no controller ran with before Vulcan asked for its
 * temperatures (17 Dec): the FHS notional dwelling's class II at 0 °C to 20 °C outside and 21 °C lowest flow.
 */
const NOTIONAL_HEAT_PUMP_CONTROLLER = { ecodesign_control_class: 2, min_outdoor_temp: 0, max_outdoor_temp: 20, min_flow_temp: 21 } as const;

/**
 * A HEM:FHS heat pump circuit (a WetDistribution whose heat source is a HeatPump of the model) that a saved file
 * gives no ecodesign controller takes the notional controller it ran with (NOTIONAL_HEAT_PUMP_CONTROLLER): the
 * converter now asks for its temperatures (vulcan-model-transform `circuit_method_values`). `lines` lists each
 * with the values written in; `toCheck` asks the assessor to check it. A new circuit has no file and is asked.
 */
export function heatPumpCircuitControllerOnOpen(
  elements: readonly Element[],
): { changed: Record<string, Element>; lines: string[]; toCheck: string[] } {
  const changed: Record<string, Element> = {};
  const lines: string[] = [];
  const toCheck: string[] = [];
  const heatPumps = new Set(elements.flatMap((element) => {
    const sources = element?.type === 'System' ? element.extra_json?.HeatSourceWet : undefined;
    return sources && typeof sources === 'object' && !Array.isArray(sources)
      ? Object.entries(sources as Record<string, unknown>).filter(([, source]) => (source as Record<string, unknown> | null)?.type === 'HeatPump').map(([name]) => name)
      : [];
  }));
  if (!heatPumps.size) return { changed, lines, toCheck };
  const { min_flow_temp: lowest, max_outdoor_temp: warm, min_outdoor_temp: cold } = NOTIONAL_HEAT_PUMP_CONTROLLER;
  for (const element of elements) {
    if (!element) continue;
    const circuits = wetCircuits(element);
    if (!circuits) continue;
    let next: Record<string, unknown> | undefined;
    for (const [name, circuit] of Object.entries(circuits)) {
      const source = (circuit?.HeatSource as Record<string, unknown> | undefined)?.name;
      if (circuit?.type !== 'WetDistribution' || circuit.ecodesign_controller !== undefined || typeof source !== 'string' || !heatPumps.has(source)) continue;
      next = { ...(next ?? circuits), [name]: { ...circuit, ecodesign_controller: { ...NOTIONAL_HEAT_PUMP_CONTROLLER } } };
      lines.push(`${element.name}: ecodesign control class II, outdoor temperature for the highest flow ${cold} °C, outdoor temperature for the lowest flow ${warm} °C, lowest flow temperature ${lowest} °C`);
      toCheck.push(openNoticeToCheck({
        what: `${element.name} weather compensation`,
        action: 'enter the heat pump\'s controller values on the circuit',
        why: 'earlier versions gave this circuit the notional dwelling\'s values',
      }));
    }
    if (next) changed[element.id] = { ...element, extra_json: { ...element.extra_json, SpaceHeatSystem: next } } as Element;
  }
  return { changed, lines, toCheck };
}

/** The heating circuit the pinned HEM:FHS defaults template gave a saved file's emitters: its
 * `WetDistribution`, less its demo emitters, its zone and its heat source's name, and less its
 * thermal mass, which the converter never took (each radiator carries its own). */
function templateCircuitValues(): Record<string, unknown> {
  const circuits = (PINNED_FHS_TEMPLATE as { SpaceHeatSystem?: Record<string, Record<string, unknown>> }).SpaceHeatSystem ?? {};
  const template = Object.values(circuits).find((circuit) => circuit?.type === 'WetDistribution');
  if (!template) throw new Error('The pinned HEM:FHS defaults template has no wet heating circuit');
  const { emitters: _emitters, Zone: _zone, thermal_mass: _mass, HeatSource: heatSource, ...rest } = template;
  const { name: _name, ...source } = (heatSource ?? {}) as Record<string, unknown>;
  return { ...rest, HeatSource: source };
}

/**
 * Files before this version ran in the app with a circuit the converter made for emitters that named no
 * space heating. From version 5 the editor asked for the link before a run (the link check, and from
 * 26 Nov the editor's errors block a run), so a newer file's unlinked emitter never ran that way.
 */
export const LEGACY_EMITTER_CIRCUITS_BEFORE_CSV_VERSION = 5;

/**
 * A file saved before emitters named their space heating: a file version before
 * LEGACY_EMITTER_CIRCUITS_BEFORE_CSV_VERSION whose emitters have no `space_heat_system` (the Wet
 * Emitters section has no such column; the editor now always writes it). Each run made a heating
 * circuit for each type of emitter in each zone, named "<zone> <type>". FHS and HEM:EPC took one
 * zone, the file's first (the converter keeps the CSV's zone order); Core took each zone. Open makes
 * each such circuit a Systems row with the values the run gave it, and links the emitters to it, so
 * the model runs as it did: on HEM:FHS the defaults template's circuit (`templateCircuitValues`); on
 * HEM:EPC none, as HEM:EPC states its own. Core seeded from the model's own defaults file, which
 * open cannot read; no app target runs Core, so it takes the pinned template's values too. The
 * circuit's heat source is the model's only one (`onlyHeatSourceName`), or none with two or more,
 * so the converter asks. A name another element has takes a number ("Zone 1 radiator 2"). Returns
 * the circuits added, the emitters changed, the write-in lines (two per circuit) and the values
 * written in (one per circuit and one per emitter link).
 */
export function legacyEmitterCircuitsOnOpen(
  elements: readonly Element[],
  zones: readonly { id: string; name: string }[],
  modelProfile: 'core' | 'fhs' | 'epc',
  csvVersion: number,
  newId: () => string,
): { added: Element[]; changed: Record<string, Element>; lines: string[]; count: number } {
  const none = { added: [], changed: {}, lines: [], count: 0 };
  if (csvVersion >= LEGACY_EMITTER_CIRCUITS_BEFORE_CSV_VERSION) return none;
  const emitters = elements.filter((element): element is Element & { type: 'WetEmitter'; subcategory?: string; space_heat_system?: string } =>
    element?.type === 'WetEmitter');
  if (!emitters.length || emitters.some((emitter) => emitter.space_heat_system !== undefined)) return none;
  const zoneName = new Map(zones.map((zone) => [zone.id, zone.name]));
  // The converter's `consolidates_to_single_zone`: FHS merges every zone into the first; HEM:EPC
  // takes one zone only.
  const oneZone = modelProfile === 'core' || (modelProfile === 'epc' && zones.length > 1) ? undefined : zones[0];
  const groups = new Map<string, { zone: { id: string; name: string }; emitters: Element[] }>();
  for (const emitter of emitters) {
    const own = emitter.zoneId !== undefined && zoneName.has(emitter.zoneId) ? { id: emitter.zoneId, name: zoneName.get(emitter.zoneId)! } : undefined;
    const zone = oneZone ?? own;
    // No zone or no type: the converter names the row (E024) and makes no circuit.
    if (!zone || !own || !emitter.subcategory) continue;
    const name = `${zone.name} ${emitter.subcategory}`;
    const group = groups.get(name) ?? { zone, emitters: [] };
    group.emitters.push(emitter);
    groups.set(name, group);
  }
  const taken = new Set(elements.map((element) => element.name));
  const unique = (name: string): string => {
    let out = name;
    for (let n = 2; taken.has(out); n += 1) out = `${name} ${n}`;
    taken.add(out);
    return out;
  };
  const heatSource = onlyHeatSourceName(Object.fromEntries(elements.map((element) => [element.id, element])));
  const values = modelProfile === 'epc' ? {} : templateCircuitValues();
  const added: Element[] = [];
  const changed: Record<string, Element> = {};
  const lines: string[] = [];
  for (const [ran, group] of groups) {
    const name = unique(ran);
    const source = { ...(values.HeatSource as Record<string, unknown> | undefined), ...(heatSource ? { name: heatSource } : {}) };
    const circuit: Record<string, unknown> = { type: 'WetDistribution', ...values, Zone: group.zone.name };
    if (Object.keys(source).length) circuit.HeatSource = source;
    else delete circuit.HeatSource;
    added.push({
      id: newId(), name, type: 'System', subcategory: 'SpaceHeatSystem', zoneId: group.zone.id, coordinates: [],
      parent_element: null, extra_json: { SpaceHeatSystem: { [name]: circuit } },
      // Its name is the one this open gives it, not one the editor keeps in step: saved as such, it reopens unchanged.
      _nameAutoSync: false,
    } as unknown as Element);
    for (const emitter of group.emitters) changed[emitter.id] = { ...emitter, space_heat_system: name } as Element;
    lines.push(`Vulcan added space heating '${name}', the circuit each run used${legacyCircuitValuesText(circuit)}${heatSource ? '' : '. It has no heat source. Choose its heat source'}`);
    const names = group.emitters.map((emitter) => emitter.name).join(', ');
    lines.push(`Space heating of ${group.emitters.length > 3 ? `${group.emitters.length} emitters (${names})` : names} is now '${name}'`);
  }
  return { added, changed, lines, count: added.length + Object.keys(changed).length };
}

/** The circuit values the write-in lists, with their units; the heat source last. */
const LEGACY_CIRCUIT_FIELDS: readonly (readonly [path: readonly string[], unit: string])[] = [
  [['design_flow_temp'], ' °C'],
  [['temp_diff_emit_dsgn'], ' K'],
  [['variable_flow'], ''],
  [['min_flow_rate'], ' l/min'],
  [['max_flow_rate'], ' l/min'],
  [['design_flow_rate'], ' l/min'],
  [['ecodesign_controller', 'ecodesign_control_class'], ''],
  [['ecodesign_controller', 'min_flow_temp'], ' °C'],
  [['ecodesign_controller', 'min_outdoor_temp'], ' °C'],
  [['ecodesign_controller', 'max_outdoor_temp'], ' °C'],
  [['HeatSource', 'temp_flow_limit_upper'], ' °C'],
  [['HeatSource', 'name'], ''],
];

/** A circuit's values as its form names them (`resolveFieldLabelContent`): ": Design flow temperature 55 °C, …". */
function legacyCircuitValuesText(circuit: Record<string, unknown>): string {
  const parts = LEGACY_CIRCUIT_FIELDS.flatMap(([path, unit]) => {
    const value = path.reduce<unknown>((node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined), circuit);
    if (value === undefined) return [];
    const key = path[path.length - 1]!;
    const label = key === 'name' ? 'Heat source' : resolveFieldLabelContent(key);
    return [`${label} ${typeof value === 'boolean' ? (value ? 'yes' : 'no') : `${value}${unit}`}`];
  });
  return parts.length ? `: ${parts.join(', ')}` : '';
}
