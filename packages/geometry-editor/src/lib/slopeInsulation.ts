// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { layerWrittenFields } from './assemblyAppliedUi';
import { fabricRow } from './fabricRows';
import { fieldLabel } from './fieldPresentation';
import { getHemieBundle, parseRoofRole } from './hemieBundles';
import { HEMIE_CONSTRUCTION_FIELDS, HEMIE_DETAIL_FIELDS, hemieConstructionType, hemieElementValue, hemieRoofLocations, hemieValueLabel } from './hemieFabric';
import { openNoticeLeftOut, openNoticeLine } from './openNoticeLine';
import type { RoofParameters } from './roofPart';
import { inferThermalMethod } from './thermalMethod';

/**
 * The insulation a roof keeps when its construction changes: a fitted roof's Use (`slopesForUse`), a slope's "Unheated
 * pitched roof" or pitch (`roofTypeChanges`), and a model an earlier editor saved after one (`roofFieldsOnOpen`). The
 * converter refuses a field the new construction does not take (`hemie.rs` `element_override_keys`), and the panel
 * shows no field to clear it.
 *
 * One rule covers every heated slope, a room's or a vaulted ceiling's: its insulation is in the slope, so a location it
 * states is At rafters. The converter sends that for a vaulted ceiling and leaves it out for a room (`hemie.rs`
 * `construction_by_area`), so nothing here asks which of the two a slope is, and walls drawn later change nothing.
 */

const HEATED = 'heated_pitched_roof';
const LOFT = 'unheated_pitched_roof';
const FLAT = 'flat_roof';
const THATCHED = 'thatched_roof';
/** The roofs whose construction an edit changes, as a notice says them. A bay's roof has no Use and no such choice. */
const ROOF_WORDS: Readonly<Record<string, string>> = { [HEATED]: 'a heated roof', [LOFT]: 'a loft', [FLAT]: 'a flat roof', [THATCHED]: 'a thatched roof' };
/** Insulation at the rafters is in the slope: the one location a heated slope's insulation can have. */
const AT_RAFTERS = 'at_rafters';
/** What describes the insulation layer itself, so it is true only where that layer is. */
const LAYER: readonly string[] = ['insulation_thickness', 'insulation_thermal_conductivity'];

/** The insulation fields and details a roof construction takes, of those the converter refuses on one that does not. */
const takenBy = (type: string): string[] => [
  ...(type === HEATED ? ['insulation_location'] : []),
  ...HEMIE_CONSTRUCTION_FIELDS[type]!.filter((key) => key.startsWith('insulation_')), ...(HEMIE_DETAIL_FIELDS[type] ?? [])];
/** Every such field: a flat or thatched roof's are a loft's too. Read at each call: `hemieFabric` can load after this module. */
const roofFields = () => [...new Set([...takenBy(LOFT), ...takenBy(HEATED)])];
const holds = (element: Element, key: string) => hemieElementValue(element, key) !== undefined;

type HemieSettings = Readonly<Record<string, string>> | undefined;
/** What the notices and rules read of the model. `existing`: the model is an existing building (`TargetRules.constructionBands`). */
export interface RoofModel { hemieSettings: HemieSettings; existing: boolean; csvVersion?: number }

/** The fitted roof's parameters for a slope of one. */
const roofOf = (element: Element, elements: readonly Element[]): RoofParameters | undefined => {
  const tag = getHemieBundle(element);
  return tag?.kind !== 'roof' ? undefined : elements.map(getHemieBundle).find((t) => t?.bundle_id === tag.bundle_id && t.parameters)?.parameters as RoofParameters | undefined;
};
/** A roof's construction (`hemieConstructionType`); none for one with no plane yet (a roof saved as its parameters). */
const roofType = (element: Element, elements: readonly Element[]): string | undefined =>
  ((element.coordinates?.length ?? 0) < 3 ? undefined : hemieConstructionType(element, elements));

interface Change { before: Element; after: Element; from: string; to: string; gone: string[]; located: boolean; atRafters: boolean }

/**
 * `slope` as the construction `to` takes it: the fields `to` does not take go, and a heated slope's location is At
 * rafters. `from`, what it was, decides only whether its insulation layer is still there: a heated slope holds what was
 * at a loft's rafters, a loft holds a heated slope's layer at its rafters, and a flat roof holds neither. A loft with no
 * layer from the slopes does not keep their location: HEM:EPC can read At rafters with no thickness as no insulation.
 * `was`: the slope as `from`, whose Fabric tab row it took.
 */
function changeRoof(slope: Element, from: string, to: string, was: Element, elements: readonly Element[], { hemieSettings, csvVersion }: RoofModel): Change {
  const takes = takenBy(to);
  const own = hemieElementValue(slope, 'insulation_location');
  const row = () => fabricRow(was, elements, { settings: hemieSettings, csvVersion })?.takes.insulation_location;
  const atRafters = (own ?? (from === HEATED ? AT_RAFTERS : takenBy(from).includes('insulation_location') ? row() : undefined)) === AT_RAFTERS;
  const moved = from !== to;
  // A place the new roof does not have: at the rafters of a flat roof, above the joists of a loft.
  const noPlace = moved && to !== HEATED && own !== undefined && hemieRoofLocations(to)?.includes(String(own)) === false;
  const layerGoes = moved && (noPlace || (to === HEATED && !atRafters) || (from === HEATED && to === FLAT));
  const layer = LAYER.some((key) => holds(slope, key));
  const bare = from === HEATED && to === LOFT && !layer;
  const gone = roofFields().filter((key) => holds(slope, key)
    && (!takes.includes(key) || (bare && key === 'insulation_location') || (layerGoes && (LAYER.includes(key) || (key === 'insulation_location' && to !== HEATED)))));
  // A value no roof has is left for the converter's schema check to refuse, as the converter leaves it.
  const known = [LOFT, FLAT].some((type) => hemieRoofLocations(type)?.includes(String(own)));
  const located = to === HEATED ? known && own !== AT_RAFTERS
    : from === HEATED && to === LOFT && own === undefined && layer;
  if (!gone.length && !located) return { before: slope, after: slope, from, to, gone, located, atRafters };
  const extra = Object.fromEntries(Object.entries(slope.extra_json ?? {}).filter(([key]) => !gone.includes(key)));
  return { before: slope, after: { ...slope, extra_json: { ...extra, ...(located ? { insulation_location: AT_RAFTERS } : {}) } } as Element, from, to, gone, located, atRafters };
}

const listed = (items: readonly string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

/** A value of `elements` as a notice shows it, with its slopes where not all of them share it: "150 mm on Roof 1 N and 200 mm on Roof 1 S". */
function shownValue(elements: ReadonlyArray<Element | null>, key: string, type?: string): string | undefined {
  const on = new Map<string, string[]>();
  for (const element of elements) {
    const value = element ? hemieElementValue(element, key) : undefined;
    if (!element || value === undefined) continue;
    const shown = key === 'vulcan_assembly_v1' ? '' : `${hemieValueLabel(key, value, type)}${key === 'u_value' ? ' W/m²·K' : key === 'thermal_resistance_construction' ? ' m²·K/W' : ''}`;
    on.set(shown, [...(on.get(shown) ?? []), element.name]);
  }
  if (!on.size) return undefined;
  const same = on.size === 1 && [...on.values()][0]!.length === elements.length;
  return listed([...on].map(([shown, names]) => (same ? shown : `${shown}${shown ? ' ' : ''}on ${names.join(', ')}`)));
}

/**
 * "insulation location At joists, insulation thickness 150 mm on Roof 1 N and 200 mm on Roof 1 S": the values that
 * `elements` hold, by field (null: a slope with none). A value that not all of them share names its slopes.
 */
function shownValues(elements: ReadonlyArray<Element | null>, keys: readonly string[], type?: string): string {
  return keys.flatMap((key) => {
    const shown = shownValue(elements, key, type);
    const label = key === 'vulcan_assembly_v1' ? 'layers' : key === 'u_value' ? 'U-value' : fieldLabel(key).toLowerCase();
    return shown === undefined ? [] : [`${label} ${shown}`.trim()];
  }).join(', ');
}

/** What the assessor does for `slopes` with no insulation stated now, and none when each has a U-value or layers. `byThickness`: an insulation thickness is enough for them. */
function setInsulation(slopes: readonly Element[], what: string, existing: boolean, byThickness: boolean): string | undefined {
  const unset = slopes.filter((slope) => {
    const method = inferThermalMethod(slope, existing);
    return method === 'band' || (method === 'u_value' && !STATED_U.some((key) => holds(slope, key)));
  });
  if (!unset.length) return undefined;
  return existing && byThickness ? `Set the insulation of the ${what}.` : `Enter the U-value of the ${what}.`;
}
const STATED_U = ['thermal_resistance_construction', 'u_value'];

/**
 * The notices for `changes` to one roof, or to one element that is on none: `name` is its name. `fit`: a fitted roof
 * drawn again, so one flat plane is now its slopes; `ask`: no, where
 * another notice asks for the insulation. `room`: the roof's Use is Room in roof. HEM:EPC has no default for a vaulted
 * ceiling, so a heated slope that can be one is asked for a U-value, which a room's slope takes too. `open`: a saved
 * model, whose U-value or layers can be the slope's own, so the notice says nothing of them.
 */
function changeLines(name: string, changes: readonly Change[], existing: boolean, { fit = false, ask = true, room = false, open = false } = {}): string[] {
  const kinds = new Map<string, Change[]>();
  for (const change of changes) kinds.set(`${change.from} ${change.to}`, [...(kinds.get(`${change.from} ${change.to}`) ?? []), change]);
  return [...kinds.values()].flatMap((all) => {
    const { from, to } = all[0]!;
    const one = from === FLAT && to === FLAT ? 'flat roof' : 'slope';
    const many = (some: readonly unknown[]) => some.length > 1 || (fit && from === FLAT);
    const slopes = (some: readonly unknown[]) => (many(some) ? `${one}s` : one);
    const was = from === HEATED || from === to ? '' : from === FLAT ? 'flat roof' : 'loft';
    const before = (has: (change: Change, key: string) => boolean, keys: readonly string[]) =>
      keys.map((key) => shownValues(all.map((c) => (has(c, key) ? c.before : null)), [key], from)).filter(Boolean).join(', ');
    const lines: string[] = [];

    const located = all.filter((c) => c.located);
    if (located.length) {
      lines.push(`${openNoticeLine({
        what: `${name}: the insulation location of the ${slopes(located)}`, before: shownValue(all.map((c) => (c.located ? c.before : null)), 'insulation_location', from), after: hemieValueLabel('insulation_location', AT_RAFTERS),
        why: to === HEATED ? 'the insulation of a heated slope is in the slope' : `${many(located) ? 'their' : 'its'} insulation is in the ${slopes(located)}`,
      })}.`);
    }
    // At rafters was true of the heated slopes only.
    const bare = from === HEATED && to === LOFT ? all.filter((c) => c.gone.includes('insulation_location')) : [];
    if (bare.length) {
      const fix = ask ? setInsulation(bare.map((c) => c.after), slopes(bare), existing, true) : undefined;
      const line = openNoticeLeftOut({ what: `${name}: the insulation location of the ${slopes(bare)}`, before: hemieValueLabel('insulation_location', AT_RAFTERS), why: 'it was for the heated slopes', ...(fix ? { fix } : {}) });
      lines.push(fix ? line : `${line}.`);
    }
    const goneOf = (c: Change) => (bare.includes(c) ? c.gone.filter((key) => key !== 'insulation_location') : c.gone);
    const gone = all.filter((c) => goneOf(c).length);
    if (gone.length) {
      const keys = roofFields().filter((key) => gone.some((c) => goneOf(c).includes(key)));
      const details = !keys.some((key) => key.startsWith('insulation_'));
      const layer = keys.some((key) => key === 'insulation_location' || LAYER.includes(key));
      const unset = ask ? gone.filter((c) => goneOf(c).includes('insulation_thickness')) : [];
      const fix = unset.length ? setInsulation(unset.map((c) => c.after), to === FLAT ? 'flat roof' : slopes(gone), existing, to !== HEATED || room) : undefined;
      const line = openNoticeLeftOut({
        what: `${name}: the ${was ? `${was} ` : ''}${details ? 'details' : 'insulation'} set on the ${slopes(gone)}`, many: details,
        before: before((c, key) => goneOf(c).includes(key), keys),
        why: layer && from === HEATED && to === FLAT ? `it was the insulation of the ${slopes(gone)}`
          : layer && from !== HEATED && to === HEATED ? `it was the insulation of the ${was}`
          : `${ROOF_WORDS[to]} does not use ${details ? 'them' : 'it'}`,
        ...(fix ? { fix } : {}),
      });
      lines.push(fix ? line : `${line}.`);
    }

    // A U-value or layers stay as the assessor typed them, and are the new roof's now: the line asks for its own.
    if ((from === HEATED) !== (to === HEATED) && !open) {
      for (const layers of [false, true]) {
        const stay = all.filter((c) => !(to === HEATED && c.atRafters) && (inferThermalMethod(c.after, existing) === 'calculation') === layers && (layers || STATED_U.some((key) => holds(c.after, key))));
        if (!stay.length) continue;
        // The converter reads a resistance before a U-value.
        const keys = layers ? ['vulcan_assembly_v1'] : STATED_U.filter((key) => stay.some((c) => holds(c.after, key))).slice(0, 1);
        const what = layers && stay.length === all.length ? 'layers' : before((c) => stay.includes(c), keys);
        const taker = to === HEATED ? slopes(stay) : to === FLAT ? 'flat roof' : 'loft';
        const source = from === HEATED ? `heated ${slopes(stay)}` : was;
        lines.push(`${name}: the ${taker} ${to === HEATED && many(stay) ? 'keep' : 'keeps'} the ${what} that you set for the ${source}. Enter the ${layers ? 'layers' : 'U-value'} of the ${taker}.`);
      }
    }
    return lines;
  });
}

/** What says whether a fitted roof's slopes are heated. */
type SlopesUse = Pick<RoofParameters, 'use' | 'flat' | 'part'>;

/** The insulation a member states, by field: the roof fields, a U-value, or layers with what they wrote. */
const insulationOf = (m: Element): Record<string, unknown> => Object.fromEntries(
  [...new Set([...roofFields(), ...STATED_U, ...(holds(m, 'vulcan_assembly_v1') ? ['vulcan_assembly_v1', ...layerWrittenFields(m.extra_json ?? {})] : [])])].sort()
    .flatMap((key) => (holds(m, key) ? [[key, hemieElementValue(m, key)]] : [])));
const stated = (m: Element) => Object.keys(insulationOf(m)).length > 0;

/**
 * What a fitted roof's new Use does to the insulation of the `slopes` it is drawn from: each slope that changes, by id,
 * and the notices, for the roof's name. `overLoft` are the slopes over the loft beside a room and over its ceiling: with
 * no room they go, so the slopes of the loft take the insulation they agree on, or the notice names what goes. Nothing
 * changes when the Use is the same, so a plain redraw keeps every value; nor on a bay's or conservatory's roof, which
 * has no Use.
 */
export function slopesForUse(slopes: Element[], overLoft: Element[], p: SlopesUse, all: Element[], model: RoofModel): { changed: Record<string, Element>; notes: (roof: string) => string[] } {
  if (p.part) return { changed: {}, notes: () => [] };
  const room = p.use === 'room';
  const heated = !p.flat && (room || p.use === 'vaulted');
  const changes = slopes.flatMap((slope): Change[] => {
    const from = roofType(slope, all);
    const to = heated ? HEATED : p.flat ? FLAT : hemieElementValue(slope, 'thatched') === true ? THATCHED : LOFT;
    return from && from !== to && from in ROOF_WORDS ? [changeRoof(slope, from, to, slope, all, model)] : [];
  });
  const after = new Map(changes.map((c) => [c.before.id, c.after]));
  const now = () => slopes.map((slope) => after.get(slope.id) ?? slope);
  const set = room ? [] : overLoft.filter(stated);
  const agreed = set.length && set.every((m) => JSON.stringify(insulationOf(m)) === JSON.stringify(insulationOf(set[0]!))) ? insulationOf(set[0]!) : null;
  // At rafters alone says only that the insulation of a heated slope is in the slope, so the loft's is still to take.
  const kept = now().some((slope) => Object.entries(insulationOf(slope)).some(([key, value]) => key !== 'insulation_location' || value !== AT_RAFTERS));
  const takes = !!agreed && !heated && !p.flat && !kept;
  if (takes) for (const slope of slopes) after.set(slope.id, { ...(after.get(slope.id) ?? slope), extra_json: { ...(after.get(slope.id) ?? slope).extra_json, ...agreed } } as Element);
  // The slopes say the same as the loft part did: nothing goes.
  const same = !!agreed && now().every((slope) => JSON.stringify(insulationOf(slope)) === JSON.stringify(agreed));
  const overLoftLines = (roof: string): string[] => {
    if (!set.length || (same && !takes)) return [];
    const values = shownValues(set, [...roofFields(), ...STATED_U, 'vulcan_assembly_v1'], LOFT);
    const word = slopes.length > 1 ? 'slopes' : 'slope';
    if (takes) return [`${roof}: the ${word} ${slopes.length > 1 ? 'take' : 'takes'} the insulation that you set over the loft (${values}).`];
    const fix = kept ? undefined : setInsulation(now(), p.flat ? 'flat roof' : word, model.existing, !heated);
    const line = openNoticeLeftOut({
      what: `${roof}: the insulation set over the loft`, before: values,
      why: heated || p.flat ? 'the roof has no loft now' : kept ? `the ${word} ${slopes.length > 1 ? 'keep their' : 'keeps its'} own insulation` : 'its slopes were not the same', ...(fix ? { fix } : {}),
    });
    return [fix ? line : `${line}.`];
  };
  return {
    changed: Object.fromEntries(now().flatMap((slope, i) => (slope === slopes[i] ? [] : [[slope.id, slope]]))),
    // The loft's own insulation replaces what the slopes hold: nothing of theirs is left out.
    notes: (roof) => [...(takes ? [] : changeLines(roof, changes, model.existing, { fit: true, room, ask: !set.length })), ...overLoftLines(roof)],
  };
}

/** `changes` by the fitted roof they are on, else each element alone, with the name its notice takes (the roof's for more than one slope of it) and whether the roof's Use is Room in roof. */
function byRoof(changes: readonly Change[], alone: boolean, elements: readonly Element[]): Array<{ name: string; on: Change[]; room: boolean }> {
  const roofs = new Map<string, Change[]>();
  for (const change of changes) {
    const tag = getHemieBundle(change.before);
    const key = tag?.kind === 'roof' ? tag.bundle_id : change.before.id;
    roofs.set(key, [...(roofs.get(key) ?? []), change]);
  }
  return [...roofs.values()].map((on) => {
    const tag = getHemieBundle(on[0]!.before);
    return { name: tag?.kind === 'roof' && (!alone || on.length > 1) ? tag.bundle_name ?? on[0]!.before.name : on[0]!.after.name, on, room: roofOf(on[0]!.before, elements)?.use === 'room' };
  });
}

/**
 * What an edit of elements does to the insulation of each whose roof construction it changes (its "Unheated pitched
 * roof", or a slope made flat): the elements that change, by id, and the notices. `edits` gives each before and after it.
 */
export function roofTypeChanges(edits: ReadonlyArray<{ before: Element; after: Element }>, elements: readonly Element[], model: RoofModel): { lines: string[]; changed: Record<string, Element> } {
  const changes = edits.flatMap(({ before, after }): Change[] => {
    const from = roofType(before, elements);
    const to = roofType(after, elements);
    return from && to && from !== to && from in ROOF_WORDS && to in ROOF_WORDS ? [changeRoof(after, from, to, before, elements, model)] : [];
  });
  return {
    lines: byRoof(changes, true, elements).flatMap(({ name, on, room }) => changeLines(name, on, model.existing, { room })),
    changed: Object.fromEntries(changes.filter((c) => c.after !== c.before).map((c) => [c.after.id, c.after])),
  };
}

/**
 * Opening a model: a roof an earlier editor changed (a loft made heated, a roof made flat), which kept fields its
 * construction does not take, loses them as the change takes them off now (`changeRoof`), and a heated slope's location
 * is At rafters, with one notice for each roof. A roof with no such field stays as saved: its thickness can be one the
 * assessor typed for it. On a heated slope with such a field the two cannot be told apart, except at the rafters, so the
 * line gives the thickness that went.
 */
export function roofFieldsOnOpen(elements: readonly Element[], model: RoofModel): { lines: string[]; changed: Record<string, Element> } {
  const changes = elements.flatMap((element): Change[] => {
    if (element.type !== 'BuildingElementOpaque' || !roofFields().some((key) => holds(element, key)) || roofOf(element, elements)?.part) return [];
    const to = roofType(element, elements);
    if (!to || !(to in ROOF_WORDS)) return [];
    const from = to !== HEATED ? to : hemieElementValue(element, 'insulation_location') === 'above_joists' ? FLAT : LOFT;
    const now = changeRoof(element, to, to, element, elements, model);
    return now.gone.length || now.located ? [changeRoof(element, from, to, { ...element, ...(from === FLAT ? { pitch: 0 } : { is_unheated_pitched_roof: true }) } as Element, elements, model)] : [];
  });
  return {
    lines: byRoof(changes, false, elements).flatMap(({ name, on, room }) => changeLines(name, on, model.existing, { room, open: true })),
    changed: Object.fromEntries(changes.map((c) => [c.after.id, c.after])),
  };
}

/** The slopes over the loft beside a room in the roof and over its ceiling (`slopesForUse`), as drawn. */
export const overLoftMembers = (members: readonly Element[]): Element[] => members.filter((m) => (m.coordinates?.length ?? 0) >= 3
  && ['loft', 'over', 'void'].includes(parseRoofRole(getHemieBundle(m)!.role)?.kind ?? ''));
