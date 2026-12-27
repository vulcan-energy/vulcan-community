// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { GeometryUnusedKeysContribution } from '../../../geometry-editor-host/src/inspectorContributions';
import type { GeometrySchemaPort, TargetRules } from '../../../geometry-editor-host/src/schemaPort';
import type { Element } from '../geometry/types';
import type { UnusedInput } from '../types/buildErrors';
import { HEMIE_ELEMENT_KEYS, HEMIE_FRONT_DOOR, hemieFieldLabel, hemieFieldUnit, hemieValueLabel } from './hemieFabric';
import { resolveIssueTarget, issuePathSegments } from './issueTarget';
import { plainLabel, resolveFieldLabelContent } from './schemaDescriptionOverrides';
import { fieldUnitForAdornment, resolveFieldPresentation, valueLabel } from './fieldPresentation';
import { layersWrote } from './assemblyAppliedUi';
import { elementAssemblyFabric } from './assemblyFabric';
import { GROUND_FLOOR_TYPE_LABELS, parseWindShieldLocation } from './groundFloor';
import { groundFloorTypeSupportsViewerElevation } from './groundFloorSubtype';
import { GROUND_FIELD_OWNER_MARKS, groundFieldUserOwned, numbersClose, WALLS_U_EPS } from './groundSuspendedFabricSync';
import { readFiniteNumber } from './jsonTypes';
import { listed } from './openNoticeLine';

/** Columns the drawing gives, as the save writes them: they follow it, so the kept-values line never lists one. */
export const DRAWN_COLUMNS: ReadonlySet<string> = new Set(['area', 'pitch', 'width', 'height', 'orientation360', 'base_height', 'perimeter']);

/** The target and pathway a check's unused inputs belong to: a switch of either makes them another target's. */
export const unusedInputsKey = (targetBundleId: string | null | undefined, isExistingBuilding: unknown): string =>
  `${targetBundleId ?? ''}|${isExistingBuilding === true ? 'existing' : 'other'}`;

/** One kept value in the line: its label, and its value, or "2 values" with `mixed` (each and its count) as the hover text. */
export type KeptItem = Readonly<{ key: string; label: string; value?: string; mixed?: string }>;

/**
 * The target as the kept-values line names it: its label, with the HEM:EPC pathway ("(existing building)", "(new build)").
 * Null while HEM:EPC's pathway is not chosen: the line says nothing then, since what the run uses is not known.
 */
export const keptTargetName = (rules: Pick<TargetRules, 'targetLabel' | 'constructionBands' | 'modelProfile' | 'pathwayUnstated'>): string | null =>
  rules.pathwayUnstated ? null
    : `${rules.targetLabel}${rules.constructionBands ? ' (existing building)' : rules.modelProfile === 'epc' ? ' (new build)' : ''}`;

/** "2 values: 270 (1), 100 (1)": the values the selected elements hold, with their counts; past two, "…". */
export function mixedTitle(texts: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const text of texts) counts.set(text, (counts.get(text) ?? 0) + 1);
  const entries = [...counts];
  return `${entries.length} values: ${entries.slice(0, 2).map(([text, count]) => `${text} (${count})`).join(', ')}${entries.length > 2 ? ', …' : ''}`;
}

const stated = (value: unknown) => value !== undefined && value !== null && value !== '';
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/** Where a kept value sits in the element: a top-level field, or a path in its extra_json. */
type Place = Readonly<{ field: string; at: readonly string[] }>;

const valueAt = (element: Element, at: readonly string[]): unknown =>
  at.reduce<unknown>((node, segment) => record(node)?.[segment], element as unknown);

/**
 * Where an element states `field`: its own field, its extra_json key, or (a value the converter names by model path)
 * the longest tail of the path that its extra_json holds: a System row keeps its plant under the plant's own sections
 * (`HeatSourceWet.hp.foo`), or flat.
 */
function placeOf(element: Element, field: string, path?: readonly string[]): Place | undefined {
  if (stated((element as unknown as Record<string, unknown>)[field])) return { field, at: [field] };
  for (let start = 0; path && start < path.length - 1; start += 1) {
    const at = ['extra_json', ...path.slice(start)];
    if (stated(valueAt(element, at))) return { field, at };
  }
  return stated(record(element.extra_json)?.[field]) ? { field, at: ['extra_json', field] } : undefined;
}

/**
 * Whether the user owns a value Vulcan writes itself (`TargetRules.derivedFields`): only a ground floor's typed one
 * (`groundFieldUserOwned`); a drawn value or a picker's is Vulcan's.
 */
const userOwns = (element: Element, field: string) => element.type === 'BuildingElementGround' && groundFieldUserOwned(element, field);

/**
 * The values `element` states that the current target does not use, in order: the fields the target does not read
 * (`hiddenFields`) that the user owns, the existing-building fields off that pathway, and those the target's
 * conversion leaves out (`unused`, the converter's own test, by element). Never a drawn column, or a value Vulcan
 * writes again (`derivedFields`), as Clear would not hold. An existing building's bay takes no floor of its own
 * (`hemie_bundles.rs` `attach_bays`), so there a bay's ground floor lists every input it states.
 */
export function keptPlaces(
  element: Element,
  rules: Pick<TargetRules, 'hiddenFields' | 'derivedFields' | 'constructionBands'>,
  unused: readonly UnusedInput[] | undefined,
): Place[] {
  const places = new Map<string, Place>();
  const derived = new Set(rules.derivedFields[element.type] ?? []);
  // One rule for every source: a value the drawing or a default gives is listed only when the user typed it,
  // since Clear would not hold for the rest.
  const add = (field: string, path?: readonly string[]) => {
    if (field.startsWith('_') || places.has(field)) return;
    const owned = userOwns(element, field);
    if ((derived.has(field) || DRAWN_COLUMNS.has(field)) && !owned) return;
    const place = placeOf(element, field, path);
    if (place) places.set(field, place);
  };
  for (const field of rules.hiddenFields[element.type] ?? []) add(field);
  const part = record(element.extra_json?.hemie_bundle);
  if (rules.constructionBands && element.type === 'BuildingElementGround' && part?.kind === 'bay' && part.role === 'floor') {
    for (const field of ['floor_type', 'depth_basement_floor', ...Object.keys(element.extra_json!)]) if (field !== 'hemie_bundle') add(field);
  }
  if (!rules.constructionBands) for (const field of HEMIE_ELEMENT_KEYS) if (stated(record(element.extra_json)?.[field])) add(field);
  for (const input of unused ?? []) {
    const segments = issuePathSegments(input.path);
    add(segments[segments.length - 1]!, segments);
  }
  return [...places.values()];
}

/**
 * The converter's unused inputs by the element whose panel edits them (`resolveIssueTarget`), once for the model.
 */
export function unusedByElement(
  unused: readonly UnusedInput[] | undefined,
  model: Parameters<typeof resolveIssueTarget>[1],
): ReadonlyMap<string, readonly UnusedInput[]> {
  const byElement = new Map<string, UnusedInput[]>();
  for (const input of unused ?? []) {
    const id = resolveIssueTarget(input.rowPath ?? input.path, model).elementId;
    if (id) byElement.set(id, [...(byElement.get(id) ?? []), input]);
  }
  return byElement;
}

/** Whether a floor keeps the value at `place` from another floor type: the converter names a floor's unused value (`message`) only then. */
export const keptFromFloorType = (element: Element, { field }: Place, unused: readonly UnusedInput[] | undefined): boolean =>
  element.type === 'BuildingElementGround' && !!unused?.some(({ path, message }) => message !== undefined && path.endsWith(`/${field}`));

/**
 * The host's own values `element` states while the host does not use them (`unusedKeys`): its extra_json keys. They
 * start with `_`, so `keptPlaces` skips them; nothing else on the panel shows them, as the host says.
 */
export function hostKeptPlaces(element: Element, host: GeometryUnusedKeysContribution | null | undefined): Place[] {
  const extra = record(element.extra_json);
  return (host?.keys ?? []).flatMap(({ key }) => stated(extra?.[key]) ? [{ field: key, at: ['extra_json', key] }] : []);
}

/** A number with its unit: a space before it, except ° and % (UI conventions §7). */
const withUnit = (value: number, unit: string | undefined): string => !unit ? String(value) : `${value}${unit === '°' || unit === '%' ? '' : ' '}${unit}`;

const HEMIE_KEYS: ReadonlySet<string> = new Set(HEMIE_ELEMENT_KEYS);

/** A field's label in running text. */
function keptLabel(field: string, elementType: string): string {
  if (field === HEMIE_FRONT_DOOR) return 'front door';
  if (HEMIE_KEYS.has(field)) return hemieFieldLabel(field).replace(/ \([^)]*\)$/, '').toLowerCase();
  return plainLabel(resolveFieldLabelContent(field, undefined, elementType));
}

/** A value in words, with its unit; undefined for a list or an object, which the label alone names. */
function keptValueText(field: string, value: unknown, elementType: string, subtype?: string): string | undefined {
  if (HEMIE_KEYS.has(field)) return field === HEMIE_FRONT_DOOR ? undefined : hemieValueLabel(field, value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') {
    const unit = fieldUnitForAdornment(resolveFieldPresentation({ mode: 'fhs', propertyKey: field, elementType, subtype })) ?? hemieFieldUnit(field);
    return withUnit(value, unit);
  }
  return typeof value === 'string' ? valueLabel(value) : undefined;
}

/** A plant's type, its links to other systems and the product number, which its card shows itself. */
const PLANT_LINKS: ReadonlySet<string> = new Set(['type', 'name', 'HeatSourceWet', 'product_reference']);
const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/**
 * What a product's stored plant data holds, to read: each figure and choice by its label, in the stored order. Not the
 * plant's type (its card names it), a link to another system, or a list, which has no one value. `at` is where the
 * value is stored: two plants can hold the same field.
 */
export function storedPlantRows(plants: unknown, subtype: 'HeatSourceWet' | 'HotWaterSource', at: string = subtype): { at: string; label: string; value: string }[] {
  return Object.entries(record(plants) ?? {}).flatMap(([field, value]) => {
    if (PLANT_LINKS.has(field)) return [];
    if (record(value)) return storedPlantRows(value, subtype, `${at}.${field}`);
    const text = stated(value) ? keptValueText(field, value, 'System', subtype) : undefined;
    return text === undefined ? [] : [{ at: `${at}.${field}`, label: sentence(keptLabel(field, 'System')), value: text.replace(/ fraction$/, '') }];
  });
}

/**
 * The kept-values line's items for the selected elements: each value any of them states that the target does not
 * use. A value they share shows; values that differ (or a value only some state) show "2 values", with the breakdown.
 */
export function keptItems(
  elements: readonly Element[],
  placesById: ReadonlyMap<string, readonly Place[]>,
  host?: GeometryUnusedKeysContribution | null,
): KeptItem[] {
  const fields: string[] = [];
  for (const element of elements) for (const { field } of placesById.get(element.id) ?? []) if (!fields.includes(field)) fields.push(field);
  return fields.map((field) => {
    const type = elements.find((element) => placesById.get(element.id)?.some((place) => place.field === field))!.type;
    const hostKey = host?.keys.find((candidate) => candidate.key === field);
    const texts = elements.map((element) => {
      const place = placesById.get(element.id)?.find((candidate) => candidate.field === field);
      if (!place) return 'not stated';
      const value = valueAt(element, place.at);
      if (hostKey) return typeof value === 'number' ? withUnit(value, hostKey.unit) : typeof value === 'boolean' ? (value ? 'Yes' : 'No') : typeof value === 'string' ? valueLabel(value) : 'stated';
      return keptValueText(field, value, element.type) ?? 'stated';
    });
    const label = hostKey?.label ?? keptLabel(field, type);
    if (new Set(texts).size > 1) return { key: field, label, mixed: mixedTitle(texts) };
    return { key: field, label, ...(texts[0] !== 'stated' ? { value: texts[0] } : {}) };
  });
}

/** Where layers record the insulation below a suspended floor's void that they gave the floor. */
const LAYERS_VOID_INSULATION = ['extra_json', 'vulcan_assembly_v1', 'thermalResistanceGroundInsulation_m2K_W'];

/** The element with its kept values removed: a top-level field cleared, an extra_json key deleted. */
export function clearedPatch(element: Element, places: readonly Place[]): Partial<Element> {
  const patch: Record<string, unknown> = {};
  let extra = record(element.extra_json);
  // A ground field the user typed goes back to Vulcan with its mark.
  const marks = element.type === 'BuildingElementGround' ? places.flatMap(({ field }) => GROUND_FIELD_OWNER_MARKS[field] ?? []) : [];
  for (const { element: flag } of marks) if (flag) patch[flag] = undefined;
  const markKeys = marks.flatMap(({ extra: keys }) => keys.map((key) => ({ field: key, at: ['extra_json', key] })));
  // A floor without a void: its layers' record goes with the value, or the layers would read as overridden.
  const layers = element.type === 'BuildingElementGround' && element.floor_type !== 'Suspended_floor' && stated(valueAt(element, LAYERS_VOID_INSULATION))
    && places.some(({ field }) => field === 'thermal_resist_insul') ? [{ at: LAYERS_VOID_INSULATION }] : [];
  for (const { at } of [...places, ...markKeys, ...layers]) {
    if (at[0] !== 'extra_json') {
      patch[at[0]!] = undefined;
      continue;
    }
    const without = (node: Record<string, unknown>, rest: readonly string[]): Record<string, unknown> => {
      const next = { ...node };
      if (rest.length === 1) delete next[rest[0]!];
      else next[rest[0]!] = without(record(node[rest[0]!]) ?? {}, rest.slice(1));
      return next;
    };
    extra = without(extra ?? {}, at.slice(1));
  }
  if (extra !== record(element.extra_json)) patch.extra_json = extra;
  return patch as Partial<Element>;
}

/** A ground floor whose type an edit changed, and the U-value the walls gave it before (`groundThermalTransmWallsFromWalls`). */
export type FloorTypeEdit = Readonly<{ before: Element; after: Element; wallsU: number | null }>;

/** Whether the user or the file, not Vulcan, the walls or the floor's layers, gave a value that only some floor types take. */
function typedFloorValue({ before, after, wallsU }: FloorTypeEdit, { field, at }: Place): boolean {
  const value = valueAt(after, at);
  if (field === 'shield_fact_location') return value !== parseWindShieldLocation(undefined);
  // A file has no mark for a typed U-value: one that is not the walls' is typed, as `takesDerivedValue` reads it.
  if (field === 'thermal_transm_walls') return groundFieldUserOwned(after, field) || !numbersClose(readFiniteNumber(value), wallsU, WALLS_U_EPS);
  if (field === 'height_upper_surface') return groundFieldUserOwned(after, field) && value !== elementAssemblyFabric(before)?.fabric?.height_upper_surface;
  if (field in GROUND_FIELD_OWNER_MARKS) return groundFieldUserOwned(after, field);
  return !layersWrote(record(after.extra_json) ?? {}, field);
}

/**
 * What a change of floor type does to each floor: the values that a target's schema takes on another floor type, and
 * none takes on this one, go (so does a viewer elevation from a basement), and a suspended floor takes the values its
 * layers give. The patches, by id, and a message that names the values the user typed; none for those that Vulcan filled.
 */
export function floorTypeChanges(edits: readonly FloorTypeEdit[], schemaPort: GeometrySchemaPort): { message?: string; patches: Record<string, Partial<Element>> } {
  // Both schemas, where loaded: a value of the other target's floor type would show again after a target change.
  const taken = (floorType: string) => schemaPort.availability !== 'available' ? [] : (['fhs', 'core'] as const).flatMap((mode) =>
    Object.entries(schemaPort.getElementSubschema(mode, 'BuildingElementGround', floorType)?.properties ?? {})
      .flatMap(([field, schema]) => ((schema as unknown) === false ? [] : [field])));
  const byType = new Set(edits.length ? Object.keys(GROUND_FLOOR_TYPE_LABELS).flatMap(taken) : []);
  const patches: Record<string, Partial<Element>> = {};
  const typed = new Map<string, Place[]>();
  for (const edit of edits) {
    const ground = edit.after;
    if (ground.type !== 'BuildingElementGround') continue;
    if (ground._base_height !== undefined && !groundFloorTypeSupportsViewerElevation(ground.floor_type)) patches[ground.id] = { _base_height: undefined } as Partial<Element>;
    const own = new Set(ground.floor_type ? taken(ground.floor_type) : []);
    // A blank type, or a target whose schema is not loaded: nothing says what the floor takes.
    if (own.size === 0) continue;
    const places = [...byType].flatMap((field) => (own.has(field) ? [] : [[field], ['extra_json', field]].flatMap((at) => (stated(valueAt(ground, at)) ? [{ field, at }] : []))));
    if (places.length) patches[ground.id] = { ...patches[ground.id], ...clearedPatch(ground, places) } as Partial<Element>;
    const named = places.filter((place) => typedFloorValue(edit, place));
    if (named.length) typed.set(ground.id, named);
    const fabric = own.has('thermal_resist_insul') ? elementAssemblyFabric(ground)?.fabric : undefined;
    if (fabric?.thermal_resist_insul != null) {
      const extra = record((patches[ground.id] ?? ground).extra_json ?? ground.extra_json) ?? {};
      patches[ground.id] = { ...patches[ground.id], extra_json: { ...extra, thermal_resist_insul: fabric.thermal_resist_insul,
        ...(fabric.height_upper_surface != null ? { height_upper_surface: fabric.height_upper_surface } : {}),
        vulcan_assembly_v1: { ...record(extra.vulcan_assembly_v1), thermalResistanceGroundInsulation_m2K_W: fabric.thermal_resist_insul } } } as Partial<Element>;
    }
  }
  if (typed.size === 0) return { patches };
  const floors = edits.flatMap(({ after }) => (typed.has(after.id) ? [after] : []));
  // Each value from the floors that state it: a floor without it is no second value.
  const items = [...new Set([...typed.values()].flat().map(({ field }) => field))].flatMap((field) =>
    keptItems(floors.filter(({ id }) => typed.get(id)!.some((place) => place.field === field)), typed).filter(({ key }) => key === field));
  const values = listed(items.map(({ label, value, mixed }) => `${label}${mixed ? ` (${mixed.split(':')[0]})` : value ? ` ${value}` : ''}`));
  return { patches, message: `${floors.length > 3 ? `${floors.length} floors` : listed(floors.map(({ name }) => name).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })))}: the new floor type does not use ${values}, so Vulcan removed ${items.length > 1 ? 'them' : 'it'}.` };
}
