// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { GLOBAL_ELEMENT_TYPES_FOR_NAME_SCOPE } from './elementNameDuplicates';
import { SUBTYPE_FIELDS } from './fieldDefault';

/**
 * Where a field's value comes from. Every "is this entered, a default or from the drawing"
 * decision asks `provenanceOf`: a source the provenance table recorded wins, and a field it has no
 * entry for is inferred from its value.
 */
export type FieldProvenance = 'user' | 'source';

export type ProvenanceRecord = { kind: 'element' | 'zone' | 'floor' | 'metadata'; id: string };

/** What the value-based answer compares: the value the source gives, and the value stated. */
export type ProvenanceProbe = {
  source: number | null | undefined;
  current: number | '' | null | undefined;
  /** Largest difference that still reads as the source's value. */
  tolerance?: number;
};

/**
 * Who wrote a field: the user, a named preset the user applied, or a host's estimate of the field
 * (`estimate:<source>`, such as `estimate:map`, written by the host: `setFieldSources`). An estimate
 * entry also covers the drawing's own dimensions; any change to the field drops it.
 */
export type ProvenanceSource = 'user' | `preset:${string}` | `estimate:${string}`;

const isEstimate = (source: ProvenanceSource | undefined): boolean => source?.startsWith('estimate:') === true;

/**
 * Recorded sources by element id, then field: a top-level or `extra_json` key, or the
 * `nestedField` path of a value inside an `extra_json` object. It holds only entries its value
 * cannot tell (`keepsEntry`), so it is exactly what the `Provenance` Metadata row saves.
 */
export type ProvenanceTable = Readonly<Record<string, Readonly<Record<string, ProvenanceSource>>>>;

export const PROVENANCE_METADATA_KEY = 'Provenance';

/**
 * The value an element field takes when nobody entered it (`elementFieldSource`), or `null` when
 * the defaults are not loaded and nothing can be told.
 */
export type FieldSourceOf = ((element: Element, field: string) => unknown) | null;

const DEFAULT_TOLERANCE = 0.005;

/**
 * The table's entry when it has one (`user`, or `source` for a preset). Otherwise `user` when the
 * stated value differs from its source; `source` when it is blank, equal within `tolerance`, or
 * there is no source to differ from.
 */
export function provenanceOf(
  table: ProvenanceTable,
  record: ProvenanceRecord,
  field: string,
  probe: ProvenanceProbe,
): FieldProvenance {
  const recorded = record.kind === 'element' ? table[record.id]?.[field] : undefined;
  if (recorded) return recorded === 'user' ? 'user' : 'source';
  const { source, current, tolerance = DEFAULT_TOLERANCE } = probe;
  if (source === null || source === undefined || !Number.isFinite(source)) return 'source';
  return typeof current === 'number' && Number.isFinite(current) && Math.abs(current - source) > tolerance
    ? 'user'
    : 'source';
}

// Identity, the type discriminators that choose which defaults apply, and the drawing's own
// dimensions: a drag changes them in the user's write, and their authored overrides have markers
// of their own (overrideProvenance.ts).
const UNRECORDED_FIELDS = new Set([
  'id', 'type', 'name', 'zoneId', 'parent_element', 'floorId', 'isPlaceholder',
  'width', 'height', 'area', 'pitch', 'orientation360', 'base_height',
  ...SUBTYPE_FIELDS,
]);

type Scalar = string | number | boolean;
const isScalar = (value: unknown): value is Scalar =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
const isBlank = (value: unknown): boolean => value === undefined || value === null || value === '';

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The field name of a value inside an `extra_json` object, such as a radiator circuit's thermal
 * mass (`nestedField('SpaceHeatSystem', circuit, 'thermal_mass')`): a JSON Pointer (RFC 6901), so
 * it starts with `/`, which no top-level field does.
 */
export const nestedField = (...keys: string[]): string =>
  keys.map((key) => `/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`).join('');
const isNested = (field: string) => field.startsWith('/');

function fieldValue(element: Element, field: string): unknown {
  if (isNested(field)) {
    return field.slice(1).split('/').map((key) => key.replace(/~1/g, '/').replace(/~0/g, '~'))
      .reduce<unknown>((value, key) => (isObject(value) ? value[key] : undefined), element.extra_json);
  }
  const own = element as unknown as Record<string, unknown>;
  return field in own ? own[field] : element.extra_json?.[field];
}

/**
 * Whether the value alone cannot tell this entry, so it must be kept: a preset always; a user entry
 * only on a value equal to its source (default or assembly), which would otherwise read as that
 * source. Without loaded defaults nothing can be told, so every entry is kept. A nested field is
 * always kept: it has no source to compare with.
 */
function keepsEntry(source: ProvenanceSource, element: Element, field: string, sourceOf: FieldSourceOf): boolean {
  const value = fieldValue(element, field);
  if (isBlank(value)) return false;
  if (source !== 'user' || !sourceOf || isNested(field)) return true;
  const fallback = sourceOf(element, field);
  if (isBlank(fallback)) return false;
  if (typeof value === 'number' && typeof fallback === 'number') return Math.abs(value - fallback) <= DEFAULT_TOLERANCE;
  return String(value) === String(fallback);
}

/**
 * The scalar fields an edit changed. Inside `extra_json` it follows objects that exist on both
 * sides (`nestedField`); a whole object added or removed is a creation or removal, as an element's
 * is, and records nothing. Arrays record nothing.
 */
function changedFields(before: Element, after: Element, recordsUnrecorded: (field: string) => boolean): string[] {
  const fields: string[] = [];
  const scan = (a: Record<string, unknown>, b: Record<string, unknown>, path: string[] | null) => {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (key.startsWith('_') || a[key] === b[key]) continue;
      if (!path?.length && UNRECORDED_FIELDS.has(key) && !recordsUnrecorded(key)) continue;
      if ((isScalar(b[key]) || isBlank(b[key])) && (isScalar(a[key]) || isBlank(a[key]))) {
        fields.push(path?.length ? nestedField(...path, key) : key);
      } else if (path && isObject(a[key]) && isObject(b[key])) scan(a[key], b[key], [...path, key]);
    }
  };
  scan(before as unknown as Record<string, unknown>, after as unknown as Record<string, unknown>, null);
  if (before.extra_json !== after.extra_json) scan(before.extra_json ?? {}, after.extra_json ?? {}, []);
  return fields;
}

/**
 * Records `source` for every scalar field an edit changed on an element that existed before it.
 * Creating an element records nothing, and committing a drawn placeholder is its creation; removing
 * one records nothing. Returns `table` itself when nothing changed.
 */
export function recordProvenance(
  table: ProvenanceTable,
  before: Readonly<Record<string, Element>>,
  after: Readonly<Record<string, Element>>,
  source: ProvenanceSource,
  sourceOf: FieldSourceOf,
): ProvenanceTable {
  let next: Record<string, Record<string, ProvenanceSource>> | null = null;
  for (const id in after) {
    const previous = before[id];
    const element = after[id];
    if (!previous || previous === element || previous.isPlaceholder) continue;
    // Any change to an estimated field drops the estimate, a drawn dimension's too: the value is the user's.
    const recordsUnrecorded = (field: string) => isEstimate(table[id]?.[field]);
    for (const field of changedFields(previous, element, recordsUnrecorded)) {
      const keep = !UNRECORDED_FIELDS.has(field) && keepsEntry(source, element, field, sourceOf);
      const current = (next ?? table)[id]?.[field];
      if (keep ? current === source : current === undefined) continue;
      next ??= { ...table };
      const entries = { ...next[id] };
      if (keep) entries[field] = source;
      else delete entries[field];
      if (Object.keys(entries).length) next[id] = entries;
      else delete next[id];
    }
  }
  return next ?? table;
}

/** An element's key in the `Provenance` row: its zone (or, for a global type, the type) and its name. */
export const recordKey = (element: Element, zoneNameById: ReadonlyMap<string, string>): string =>
  `e:${GLOBAL_ELEMENT_TYPES_FOR_NAME_SCOPE.has(element.type) ? element.type : zoneNameById.get(element.zoneId ?? '') ?? ''}/${element.name}`;

/** Each element's key; elements that share a name in one scope have none, as no key names one of them. */
function uniqueRecordKeys(elements: readonly Element[], zoneNameById: ReadonlyMap<string, string>): Map<Element, string> {
  const byKey = new Map<string, Element[]>();
  for (const element of elements) {
    const key = recordKey(element, zoneNameById);
    byKey.set(key, [...(byKey.get(key) ?? []), element]);
  }
  return new Map([...byKey].flatMap(([key, named]) => (named.length === 1 ? [[named[0], key] as const] : [])));
}

/**
 * The `Provenance` Metadata row's value: JSON with sorted keys, `e:<zone or global type>/<name>`
 * then field, holding the entries the saved values cannot tell. `null` when there are none, so a
 * model nobody edited saves no row.
 */
export function provenanceMetadataValue(
  table: ProvenanceTable,
  elements: readonly Element[],
  zoneNameById: ReadonlyMap<string, string>,
  sourceOf: FieldSourceOf,
): string | null {
  const saved: Record<string, Record<string, ProvenanceSource>> = {};
  for (const [element, key] of uniqueRecordKeys(elements, zoneNameById)) {
    const entries = table[element.id];
    if (!entries) continue;
    for (const field of Object.keys(entries).sort()) {
      if (keepsEntry(entries[field], element, field, sourceOf)) (saved[key] ??= {})[field] = entries[field];
    }
  }
  const keys = Object.keys(saved).sort();
  return keys.length ? JSON.stringify(Object.fromEntries(keys.map((key) => [key, saved[key]]))) : null;
}

/** Reads a `Provenance` row value. Throws when it is not an object of `{ field: source }` objects. */
export function parseProvenanceMetadataValue(raw: string): Record<string, Record<string, ProvenanceSource>> {
  const parsed: unknown = JSON.parse(raw);
  if (!isObject(parsed)) throw new Error('not a JSON object');
  for (const [key, entries] of Object.entries(parsed)) {
    if (!isObject(entries)) throw new Error(`${key} is not an object`);
    for (const [field, source] of Object.entries(entries)) {
      if (typeof source !== 'string' || !(source === 'user' || /^(preset|estimate):./.test(source))) {
        throw new Error(`${key} ${field} has unknown source ${JSON.stringify(source)}`);
      }
    }
  }
  return parsed as Record<string, Record<string, ProvenanceSource>>;
}

/** The table for loaded elements from a parsed row; entries naming no element, or several, are dropped. */
export function provenanceTableFromMetadata(
  saved: Readonly<Record<string, Readonly<Record<string, ProvenanceSource>>>> | undefined,
  elements: readonly Element[],
  zoneNameById: ReadonlyMap<string, string>,
): ProvenanceTable {
  if (!saved) return {};
  const table: Record<string, Record<string, ProvenanceSource>> = {};
  for (const [element, key] of uniqueRecordKeys(elements, zoneNameById)) {
    const entries = saved[key];
    if (entries) table[element.id] = { ...entries };
  }
  return table;
}
