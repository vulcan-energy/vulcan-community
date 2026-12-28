// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { readRecord } from './jsonTypes';
import { openNoticeToCheck } from './openNoticeLine';
import { nestedField, type ProvenanceSource, type ProvenanceTable } from './provenance';
import { ZONE_UNCONDITIONED } from './unconditionedZones';

/**
 * The sections a Systems row holds one entry of, by a key that the converter merges rows by and links name. Not a hot
 * water source: a model takes one, keyed by the main source's name ('hw cylinder') the FHS targets read.
 *
 * One rule: a row's entry has one key, from the write that adds the row, and no other row of its section holds it. A heat
 * source keeps its key through every later write (a rename, a type, a preset, a product, a clear), so a link to it holds.
 * A key is never on screen: the row's name is. Every write goes through `withSystemKeys`; a saved model's heat sources
 * through `heatSourceKeysOnOpen`. Nothing else makes or repairs a key.
 */
const KEYED_SECTIONS = ['HeatSourceWet', 'HeatSourceWarmAir', 'PreHeatedWaterSource', 'SpaceCoolSystem', 'SpaceHeatSystem', ZONE_UNCONDITIONED];
const HEAT_SOURCE = 'HeatSourceWet';

const sectionOf = (row: Element | undefined): string | undefined =>
  (row?.type === 'System' && !row.isPlaceholder && row.subcategory && KEYED_SECTIONS.includes(row.subcategory) ? row.subcategory : undefined);
const keysIn = (row: Element | undefined, section: string): string[] =>
  (row?.type === 'System' && !row.isPlaceholder ? Object.keys(readRecord(readRecord(row.extra_json)[section])) : []);

/** Each link to a heat source in a system's entries, from its old key to its new one. The same object when none changes. */
const withHeatSourceLinks = (extra: Record<string, unknown>, moved: ReadonlyMap<string, string>): Record<string, unknown> => {
  if (!moved.size) return extra;
  let changed = false;
  const link = (holder: Record<string, unknown>, field: string) => {
    const to = moved.get(String(holder[field]));
    if (to === undefined) return holder;
    changed = true;
    return { ...holder, [field]: to };
  };
  const next = { ...extra };
  for (const section of ['HotWaterSource', 'PreHeatedWaterSource', 'SpaceHeatSystem', 'SpaceCoolSystem']) {
    if (!extra[section]) continue;
    next[section] = Object.fromEntries(Object.entries(readRecord(extra[section])).map(([key, value]) => {
      const system = link(readRecord(value), HEAT_SOURCE);
      const source = readRecord(system.HeatSource);
      if (typeof source.name === 'string') return [key, { ...system, HeatSource: link(source, 'name') }];
      const heaters = Object.entries(source).map(([heater, held]) => [heater, readRecord(held).type === HEAT_SOURCE ? link(readRecord(held), 'name') : held]);
      return [key, system.HeatSource ? { ...system, HeatSource: Object.fromEntries(heaters) } : system];
    }));
  }
  return changed ? next : extra;
};

/** `row` with its entries under the keys `moved` gives them, and its own links to them. */
const withKeys = (row: Element, section: string, moved: ReadonlyMap<string, string>): Element => {
  if (!moved.size) return row;
  const extra = readRecord(row.extra_json);
  const entries = Object.fromEntries(Object.entries(readRecord(extra[section])).map(([key, entry]) => [moved.get(key) ?? key, entry]));
  return { ...row, extra_json: { ...(section === HEAT_SOURCE ? withHeatSourceLinks(extra, moved) : extra), [section]: entries } };
};

/** A key no row holds: the row's name, with a number when one does. */
const freeKey = (row: Element, held: ReadonlySet<string>): string => {
  const name = row.name?.trim() || 'Heat source';
  let key = name;
  for (let n = 2; held.has(key); n += 1) key = `${name} ${n}`;
  return key;
};

/** A heat source row with an entry: a row with nothing chosen yet holds an empty one, and saved flat fields are its fields. */
const withHeatSourceEntry = (row: Element, held: ReadonlySet<string>): Element => {
  if (sectionOf(row) !== HEAT_SOURCE || keysIn(row, HEAT_SOURCE).length) return row;
  const fields = Object.entries(readRecord(row.extra_json)).filter(([key]) => key !== HEAT_SOURCE);
  const own = (key: string) => key.startsWith('_') || key === 'HotWaterSource';
  return { ...row, extra_json: {
    ...Object.fromEntries(fields.filter(([key]) => own(key))),
    [HEAT_SOURCE]: { [freeKey(row, held)]: Object.fromEntries(fields.filter(([key]) => !own(key))) },
  } };
};

/**
 * A write's Systems rows, each entry under its one key (the rule above). The rows a write adds together (a copy of a
 * tank and its heat source) keep their links to each other. `null` when no row changes.
 */
export function withSystemKeys(
  before: Readonly<Record<string, Element>>,
  after: Readonly<Record<string, Element>>,
  provenance: ProvenanceTable,
): { elementsById: Record<string, Element>; provenance: ProvenanceTable } | null {
  const written = Object.keys(after).filter((id) => after[id] !== before[id] && sectionOf(after[id]));
  if (!written.length) return null;
  const elementsById: Record<string, Element> = { ...after };
  let changed = false;
  let table = provenance;
  const copied = new Map<string, string>();
  const waiting = new Set(written);
  for (const id of written) {
    waiting.delete(id);
    const section = sectionOf(after[id])!;
    const was = sectionOf(before[id]) === section ? before[id] : undefined;
    const old = keysIn(was, section);
    // The keys the other rows hold. A row of this write still to come holds only those it had.
    const held = new Set(Object.values(elementsById).flatMap((other) => (other.id === id ? [] : keysIn(waiting.has(other.id) ? before[other.id] : other, section))));
    const row = withHeatSourceEntry(after[id]!, new Set([...held, ...Object.values(after).flatMap((other) => keysIn(other, section))]));
    const keys = keysIn(row, section);
    const moved = new Map<string, string>();
    if (section === HEAT_SOURCE && old.length === 1 && keys.length === 1) {
      // The entry it has, whatever key a preset or a product writes.
      if (keys[0] !== old[0]) moved.set(keys[0]!, old[0]!);
    } else {
      for (const key of keys) {
        if (!held.has(key) || (was && old.includes(key) && was.name === row.name)) continue;
        const next = freeKey(row, new Set([...held, ...keys, ...moved.values()]));
        moved.set(key, next);
        if (!was && section === HEAT_SOURCE) copied.set(key, next);
      }
    }
    const keyed = withKeys(row, section, moved);
    if (keyed === after[id]) continue;
    changed = true;
    elementsById[id] = keyed;
    const own = table[id];
    for (const [from, to] of moved) {
      const at = nestedField(section, from);
      if (!own || !Object.keys(own).some((field) => field.startsWith(`${at}/`))) continue;
      const fields: Record<string, ProvenanceSource> = {};
      for (const [field, source] of Object.entries(table[id]!)) fields[field.startsWith(`${at}/`) ? `${nestedField(section, to)}${field.slice(at.length)}` : field] = source;
      table = { ...table, [id]: fields };
    }
  }
  for (const id of copied.size ? Object.keys(after) : []) {
    const row = elementsById[id]!;
    if (before[id] || row.type !== 'System' || sectionOf(row) === HEAT_SOURCE) continue;
    const extra = withHeatSourceLinks(readRecord(row.extra_json), copied);
    if (extra !== row.extra_json) elementsById[id] = { ...row, extra_json: extra };
  }
  return changed ? { elementsById, provenance: table } : null;
}

/**
 * A saved model's heat sources, each under its one key: a row saved with nothing chosen, or with flat fields, takes its
 * entry by its name, which links and the converter had for it. Of two rows saved under one key, which the converter read as
 * one heat source or refused, the first keeps the key and the links; the notice asks the assessor to check the other.
 */
export function heatSourceKeysOnOpen(elements: readonly Element[]): { changed: Record<string, Element>; lines: string[]; toCheck: string[] } {
  const changed: Record<string, Element> = {};
  const toCheck: string[] = [];
  const saved = new Set(elements.flatMap((row) => keysIn(row, HEAT_SOURCE)));
  const held = new Map<string, Element>();
  for (const element of elements) {
    if (sectionOf(element) !== HEAT_SOURCE) continue;
    const row = withHeatSourceEntry(element, new Set([...saved, ...held.keys()]));
    const moved = new Map<string, string>();
    for (const key of keysIn(row, HEAT_SOURCE)) {
      const first = held.get(key);
      if (!first) continue;
      moved.set(key, freeKey(row, new Set([...saved, ...held.keys(), ...moved.values()])));
      toCheck.push(openNoticeToCheck({
        what: `Heat source '${row.name}'`, action: `link each system that it heats to it, or delete it`,
        why: `an earlier Vulcan saved it and '${first.name}' as one heat source`,
      }));
    }
    const keyed = withKeys(row, HEAT_SOURCE, moved);
    for (const key of keysIn(keyed, HEAT_SOURCE)) held.set(key, keyed);
    if (keyed !== element) changed[element.id] = keyed;
  }
  return { changed, lines: [], toCheck };
}
