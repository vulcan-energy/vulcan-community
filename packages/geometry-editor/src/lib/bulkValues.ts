// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createContext } from 'react';

/**
 * A value and the elements that hold it ('-' when they state none). `label` is the value as shown (a number to two
 * decimals); `value` is the stored value, which "Use for all" writes.
 */
export type DistributionEntry = { label: string; count: number; ids: string[]; value?: unknown;
  /** What the elements that state none take, with its source: shown in place of "Not stated" or the bare value. */
  taken?: Taken };
/** A value a blank takes, in words, and what gives it ("the Fabric tab"); no `from` is the target's default. */
export type Taken = Readonly<{ value: string; from?: string }>;
/** "0.68, from the glazing type" */
export const takenWords = ({ value, from }: Taken): string => `${value}, ${from ? `from ${from}` : 'default'}`;
export type PropertyDistribution = { entries: DistributionEntry[]; totalEligible: number };

/** The elements by their stored value (`valueOf`, else the label `labelOf` reads), each shown by its label. */
export const groupDistribution = <T extends { id: string }>(eligible: readonly T[], labelOf: (el: T) => string,
  valueOf?: (el: T) => unknown): PropertyDistribution => {
  const byKey = new Map<string, { label: string; ids: string[]; value?: unknown }>();
  for (const el of eligible) {
    const label = labelOf(el);
    const value = valueOf?.(el);
    const key = value === undefined ? label : JSON.stringify(value);
    const group = byKey.get(key);
    if (group) group.ids.push(el.id);
    else byKey.set(key, { label, ids: [el.id], ...(valueOf ? { value } : {}) });
  }
  const entries = [...byKey.values()].map(({ label, ids, ...value }) => ({ label, count: ids.length, ids, ...value }));
  return { entries, totalEligible: eligible.length };
};

type TakenBy = (id: string) => Taken | undefined;
/** The entries `splits` picks, each by what its elements take (`takenBy`). */
const splitByTaken = (distribution: PropertyDistribution, takenBy: TakenBy, splits: (entry: DistributionEntry) => boolean): PropertyDistribution =>
  ({ ...distribution, entries: distribution.entries.flatMap((entry) => {
    if (!splits(entry)) return [entry];
    const groups = new Map<string, DistributionEntry>();
    for (const id of entry.ids) {
      const taken = takenBy(id);
      const key = taken ? takenWords(taken) : '';
      const group = groups.get(key);
      if (group) { group.ids.push(id); group.count += 1; } else groups.set(key, { ...entry, ids: [id], count: 1, ...(taken ? { taken } : {}) });
    }
    return [...groups.values()];
  }) });
/** The distribution with its blank elements by the value each takes (`takenBy`), as each is a value of its own. */
export const byTakenValue = (distribution: PropertyDistribution | null, takenBy: TakenBy): PropertyDistribution | null =>
  distribution && splitByTaken(distribution, takenBy, (entry) => entry.label === '-');
/** For a row that shows the value each element takes: values that differ say what gives each. One that all share stays one. */
export const withSources = (distribution: PropertyDistribution | null, takenBy: TakenBy): PropertyDistribution | null =>
  distribution && (distribution.entries.length > 1 ? splitByTaken(distribution, takenBy, () => true) : distribution);

/** A chip's words after its field's name, for a screen reader: "g-value: use the glazing type: 0.68". */
export const lowerFirst = (words: string): string => words.charAt(0).toLowerCase() + words.slice(1);

/** What a line's pencil does where the elements differ. */
export const SET_ALL = 'Set all';

const unique = (texts: readonly string[]) => [...new Set(texts)];
/** The values that several blanks take, in words: "0.76 or 0.68", or "3 values". */
export const valueWords = (texts: readonly string[]): string => { const values = unique(texts); return values.length > 2 ? `${values.length} values` : values.join(' or '); };
/**
 * The words of the chip that takes out the elements' own values. `backs`: what each element it changes goes back to;
 * `total`: the elements of the row. "Use the glazing type: 0.68", or, when it changes only some, "1 window: use the glazing type, 0.68".
 */
export const backWords = (backs: readonly Taken[], total: number, noun: string): string => {
  const from = unique(backs.map((back) => back.from ?? 'the default')).join(' or ');
  const value = valueWords(backs.map((back) => back.value));
  return backs.length === total ? `Use ${from}: ${value}` : `${backs.length} ${noun}${backs.length === 1 ? '' : 's'}: use ${from}, ${value}`;
};

/**
 * What a row of the bulk editor shows for its elements' values: the one they share, "Not stated", or "2 values" with
 * its list (`BulkValues`), most common first and not stated last.
 */
export const describeDistribution = (distribution: PropertyDistribution | null) => {
  if (!distribution) {
    return {
      kind: 'none' as const,
      text: 'No eligible elements',
      title: 'No eligible elements in selection',
      inputValue: '',
      placeholder: 'Not in selection',
      entries: [] as DistributionEntry[],
    };
  }

  // A blank value takes the default (or nothing, when HEM has none): "not stated", as in the single editor.
  const entryToString = (entry: DistributionEntry) => `${entry.taken ? takenWords(entry.taken) : entry.label !== '-' ? entry.label : 'not stated'} (${entry.count})`;
  const sortedEntries = [...distribution.entries].sort((a, b) => {
    if (a.label === '-' && b.label !== '-') return 1;
    if (b.label === '-' && a.label !== '-') return -1;
    if (a.count !== b.count) return b.count - a.count;
    return a.label.localeCompare(b.label);
  });

  const onlyEntry = sortedEntries.length === 1 ? sortedEntries[0] : null;

  if (onlyEntry) {
    return {
      kind: onlyEntry.label === '-' ? 'empty' as const : 'all' as const,
      text: onlyEntry.label === '-' ? 'Not stated' : `Current: ${entryToString(onlyEntry)}`,
      title: `Current values (${distribution.totalEligible} eligible): ${entryToString(onlyEntry)}`,
      inputValue: onlyEntry.label === '-' ? '' : onlyEntry.label,
      placeholder: onlyEntry.label === '-' ? onlyEntry.taken?.value ?? 'Not stated' : '',
      entries: sortedEntries,
    };
  }

  // "2 values" for No, No from an upper floor and Yes: one value from two sources counts once, unless it is the only one.
  const distinct = new Set(sortedEntries.map((entry) => entry.taken?.value ?? entry.label)).size;
  const count = distinct > 1 ? distinct : sortedEntries.length;
  const text = `${count} values`;
  return {
    kind: 'mixed' as const,
    count,
    text,
    title: `${text}: ${sortedEntries.map(entryToString).join(', ')}`,
    inputValue: '',
    placeholder: text,
    entries: sortedEntries,
  };
};

/** What "Use for all" writes where more than one value can change: the key it copies, and each element's whole new extra_json by id. `write`: a row's own write of it (a refused number stays in its field). */
export type BulkCopy = Readonly<{ key: string; extra: Record<string, Record<string, unknown>>; write?: () => void }>;
/** What "Use for all" does with a value: a write of that value alone, or a copy, whose hint names what it clears; null has no button. */
export type UseForAll = (entry: DistributionEntry) => (() => void) | BulkCopy | null;

export type Summary = ReturnType<typeof describeDistribution>;

/** What the bulk editor gives a values list: selecting only some elements, their names, and why a row leaves some out. */
export type BulkValuesPort = Readonly<{
  selectOnly: (ids: readonly string[]) => void;
  /** A line's elements: their names, or "7 walls" where those do not fit, with the names for its hint (`names`). */
  nameOf: (entry: DistributionEntry) => { name: string; names?: string };
  /** " Leaves out <names>: <why>." for the elements a row's "Use for all" does not write (`layered`: their layers give the value). */
  leftOutNote: (ids: readonly string[], layered?: boolean) => string;
  /** "Clears U-value on 2 of 6.": the values that a copy takes out of the row's `total` elements; '' for none. */
  clears: (copy: BulkCopy, total: number) => string;
  /** Writes a copy, as one undo step. */
  write: (copy: BulkCopy) => void;
}>;

/** Given by the bulk editor (MultiSelectPanel) to every row in it, the host's fields included. */
export const BulkValuesContext = createContext<BulkValuesPort | null>(null);
