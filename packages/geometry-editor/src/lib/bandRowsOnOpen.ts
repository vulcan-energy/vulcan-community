// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { fabricRows, type BandRowOnOpen, type FabricModel } from './fabricRows';
import { HEMIE_AGE_BAND, hemieElementValue, hemieFieldLabel, hemieValueLabel } from './hemieFabric';
import { listed, openNoticeChanged, openNoticeStated, type CountedLines } from './openNoticeLine';

const label = (field: string) => (field === 'layers' ? 'layers' : hemieFieldLabel(field).replace(/ \(.*\)$/, '').toLowerCase().replace('u-value', 'U-value'));
// The converter gives these in words.
const IN_WORDS = new Set(['layers', 'edge_insulation', 'vulcan_assembly_v1']);
const valueOf = (field: string, value: unknown, type: string) => (IN_WORDS.has(field) ? String(value) : hemieValueLabel(field, value, type));
const UNIT: Readonly<Record<string, string>> = { u_value: ' W/m²·K', thermal_resistance_floor_construction: ' m²·K/W' };
const facts = (of: Readonly<Record<string, unknown>>, type: string) => Object.entries(of).map(([field, value]) => `${label(field)} (${valueOf(field, value, type)}${UNIT[field] ?? ''})`);
/** What an element had, or has now; where that is nothing, what of the other side it lacks. */
const side = (of: Readonly<Record<string, unknown>>, other: Readonly<Record<string, unknown>>, type: string) =>
  (Object.keys(of).length ? facts(of, type) : Object.keys(other).map((field) => `no ${label(field)}`));
/** Why a row's value is not a wall's, where the wall states a wall type of its own. */
const OWN_TYPE = 'a U-value and heat capacity in the Fabric tab are now only for walls with no wall type of their own';
/** Why a wall loses a value that an address start gave it by mistake (`FabricModel.notOfRow`). */
const MISTAKE = 'the address estimate gave the values of the main walls to every external wall';
const sentence = (names: readonly string[], { states, had, has }: BandRowOnOpen, type: string, bare: boolean, why: string | undefined, reason: string, ownType: boolean, host: string | undefined) => {
  if (had && has) {
    const others = Object.fromEntries(Object.entries(states).filter(([field]) => !(field in has)));
    return openNoticeChanged({ names, had: side(had, has, type), has: ownType && !Object.keys(has).length ? [`the values of ${host ?? `${names.length > 1 ? 'their' : 'its'} own wall type and age band`}`] : side(has, had, type), states: facts(others, type), why: reason });
  }
  return openNoticeStated({ names, facts: bare ? ['no insulation (0 mm)'] : facts(states, type), why });
};

export type BandRows = Readonly<{ changed: Record<string, Element>; stated: CountedLines; toCheck: CountedLines;
  /** The elements for which HEM gets another construction than before. */
  results: number;
  /** What the assessor hears of roofs that HEM:EPC now gets without their insulation location: no saved value changes. */
  method: readonly string[] }>;
export const NO_BAND_ROWS: BandRows = { changed: {}, stated: { lines: [], elements: 0 }, toCheck: { lines: [], elements: 0 }, results: 0, method: [] };

/**
 * A file older than the Fabric tab rows' age band rule: an element of another age band than the model's took its row's
 * insulation and U-value, and a wall of its own wall type took its row's U-value and heat capacity. It now states what it took, but a value of `notOfRow`. The converter compares what HEM gets before and after
 * (`FabricRow.onOpen`), and the line says which: the result stays the same, or what the element had and what it has now and states.
 * One line for the elements of which the same is true. A roof whose thickness has no location stopped the run and now
 * runs as Not known, HEM:EPC's own value, which its form shows: `toCheck` asks for the location.
 *
 * `method` names the roofs of any band with no insulation whose location the converter now leaves out (`enter_zero_insulation`).
 */
export function bandRowsOnOpen(elements: readonly Element[], model: Omit<FabricModel, 'csvVersion'>, csvVersion: number): BandRows {
  const changed: Record<string, Element> = {};
  const lines = new Map<string, { names: string[]; line: (names: readonly string[]) => string }>();
  const unlocated: string[] = [];
  const notInsulated: string[] = [];
  let results = 0;
  const drawn = elements.filter((element) => !element.isPlaceholder);
  // With no age band no element is of another, but a wall can still state a wall type of its own.
  const modelBand = model.settings?.[HEMIE_AGE_BAND];
  if (!modelBand && !drawn.some((element) => hemieElementValue(element, 'wall_construction_type') !== undefined)) return NO_BAND_ROWS;
  const rows = fabricRows(drawn, { ...model, csvVersion });
  const band = `the insulation and U-value in the Fabric tab are now for age band ${modelBand} only`;
  for (const element of drawn) {
    const row = rows.get(element);
    if (modelBand && row?.unlocated) unlocated.push(element.name);
    if (modelBand && row?.notInsulated) notInsulated.push(element.name);
    if (!row?.onOpen) continue;
    const { onOpen, constructionType: type } = row;
    if (Object.keys(onOpen.own).length) changed[element.id] = { ...element, extra_json: { ...element.extra_json, ...onOpen.own } } as Element;
    if (onOpen.had) results += 1;
    // A fact the row does not hold is the converter's: a roof with no location had no insulation.
    const bare = Object.keys(onOpen.states).every((field) => row.takes[field] === undefined);
    // The run stopped on a roof with no location, so there is no result to keep. One now not insulated can change.
    // A bay changes with its host wall, for the host's reason.
    const { ownType = false } = row.host === undefined ? row : rows.get(drawn.find(({ name }) => name === row.host)!)!;
    // The estimate's mistake is the reason only where all that changes is a value it wrote: one the assessor changed is theirs.
    const mistake = type === 'external_wall' && !Object.keys(onOpen.states).length && Object.keys(onOpen.had ?? {}).every((field) => model.notOfRow?.includes(field));
    const reason = !ownType ? band : mistake ? MISTAKE : OWN_TYPE;
    const line = (names: readonly string[]) => sentence(names, onOpen, type, bare, row.unlocated || row.notInsulated ? band : undefined, reason, ownType, row.host);
    const key = line(['']);
    const same = lines.get(key);
    if (same) same.names.push(element.name);
    else lines.set(key, { names: [element.name], line });
  }
  const named = [...lines.values()];
  return {
    changed,
    stated: { lines: named.map(({ names, line }) => line(names)), elements: named.reduce((sum, { names }) => sum + names.length, 0) },
    toCheck: { elements: unlocated.length, lines: unlocated.length
      ? [`Choose the insulation location on ${listed(unlocated)}: until then it is ${hemieValueLabel('insulation_location', 'unknown')}`] : [] },
    results,
    method: notInsulated.length ? [`Vulcan now sends ${listed(notInsulated)} to HEM:EPC without ${notInsulated.length > 1 ? 'their insulation locations, because their' : 'its insulation location, because its'} insulation thickness is 0 mm or blank. The result can change.`] : [],
  };
}
