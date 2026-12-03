// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { GeometryUnusedKeysContribution } from '../../../geometry-editor-host/src/inspectorContributions';
import type { TargetRules } from '../../../geometry-editor-host/src/schemaPort';
import type { Element } from '../geometry/types';
import type { UnusedInput } from '../types/buildErrors';
import { HEMIE_ELEMENT_KEYS, HEMIE_FRONT_DOOR, hemieFieldLabel, hemieValueLabel } from './hemieFabric';
import { resolveIssueTarget, issuePathSegments } from './issueTarget';
import { plainLabel, resolveFieldLabelContent } from './schemaDescriptionOverrides';
import { fieldUnitForAdornment, resolveFieldPresentation, valueLabel } from './fieldPresentation';
import { GROUND_FIELD_OWNER_MARKS, groundFieldUserOwned } from './groundSuspendedFabricSync';

/** Columns the drawing gives, as the save writes them: they follow it, so the kept-values line never lists one. */
export const DRAWN_COLUMNS: ReadonlySet<string> = new Set(['area', 'pitch', 'width', 'height', 'orientation360', 'base_height', 'perimeter']);

/** The target and pathway a check's unused inputs belong to: a switch of either makes them another target's. */
export const unusedInputsKey = (targetBundleId: string | null | undefined, isExistingBuilding: unknown): string =>
  `${targetBundleId ?? ''}|${isExistingBuilding === true ? 'existing' : 'other'}`;

/** One kept value in the line: its label, and its value, or "Mixed" with `mixed` as the hover text. */
export type KeptItem = Readonly<{ key: string; label: string; value?: string; mixed?: string }>;

/** The target as the kept-values line names it: its label, with the HEM:EPC pathway ("(existing building)", "(new build)"). */
export const keptTargetName = (rules: Pick<TargetRules, 'targetLabel' | 'constructionBands' | 'modelProfile'>): string =>
  `${rules.targetLabel}${rules.constructionBands ? ' (existing building)' : rules.modelProfile === 'epc' ? ' (new build)' : ''}`;

/** "Mixed: 270 (1), 100 (1)": the values the selected elements hold, with their counts; past two, "…". */
export function mixedTitle(texts: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const text of texts) counts.set(text, (counts.get(text) ?? 0) + 1);
  const entries = [...counts];
  return `Mixed: ${entries.slice(0, 2).map(([text, count]) => `${text} (${count})`).join(', ')}${entries.length > 2 ? ', …' : ''}`;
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
 * writes again (`derivedFields`), as Clear would not hold.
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
    const id = resolveIssueTarget(input.path, model, input.message).elementId;
    if (id) byElement.set(id, [...(byElement.get(id) ?? []), input]);
  }
  return byElement;
}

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
function keptValueText(field: string, value: unknown, elementType: string): string | undefined {
  if (HEMIE_KEYS.has(field)) return field === HEMIE_FRONT_DOOR ? undefined : hemieValueLabel(field, value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') {
    const unit = fieldUnitForAdornment(resolveFieldPresentation({ mode: 'fhs', propertyKey: field, elementType }));
    return withUnit(value, unit);
  }
  return typeof value === 'string' ? valueLabel(value) : undefined;
}

/**
 * The kept-values line's items for the selected elements: each value any of them states that the target does not
 * use. A value they share shows; values that differ (or a value only some state) show "Mixed", with the breakdown.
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

/** The element with its kept values removed: a top-level field cleared, an extra_json key deleted. */
export function clearedPatch(element: Element, places: readonly Place[]): Partial<Element> {
  const patch: Record<string, unknown> = {};
  let extra = record(element.extra_json);
  // A ground field the user typed goes back to Vulcan with its mark.
  const marks = element.type === 'BuildingElementGround' ? places.flatMap(({ field }) => GROUND_FIELD_OWNER_MARKS[field] ?? []) : [];
  for (const { element: flag } of marks) if (flag) patch[flag] = undefined;
  const markKeys = marks.flatMap(({ extra: keys }) => keys.map((key) => ({ field: key, at: ['extra_json', key] })));
  for (const { at } of [...places, ...markKeys]) {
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
