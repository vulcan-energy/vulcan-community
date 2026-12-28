// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import shared from '../../../../crates/vulcan-model-transform/src/part_glazing_shared.json';
import type { Element } from '../geometry/types';
import { getHemieBundle, getHemieBundleMembers, glazingHost, glazingRoofPart, partOfRoof } from './hemieBundles';
import { isSecurityRiskChosen } from './windowSecurityRisk';

/**
 * A group of glazing HEM:EPC takes as one window on an existing building: a bay's front, both bay
 * sides (one side window serves both), a conservatory wall, or a conservatory's roof. `keys` are
 * the values that are one per group (`part_glazing_shared.json`, which the converter reads too).
 */
export type PartGlazingGroup = Readonly<{
  /** What the group is, in the words the panel uses ("bay front", "bay sides", "conservatory wall 'C N'", "conservatory roof"). */
  label: string;
  windows: readonly Element[];
  keys: readonly string[];
}>;

const WALL_KEYS: readonly string[] = shared.wall;
const ROOF_KEYS: readonly string[] = shared.conservatory_roof;

const isWindow = (element: Element | undefined): element is Element => element?.type === 'BuildingElementTransparent';

/** The windows drawn in any of `hosts`. */
function windowsIn(hosts: readonly Element[], all: readonly Element[]): Element[] {
  return all.filter((element) => isWindow(element) && hosts.some((host) => element.parent_element === host.name && element.zoneId === host.zoneId));
}

/** The group `window` belongs to, or null when HEM:EPC takes it as a window of its own. */
export function partGlazingGroup(window: Element, all: readonly Element[]): PartGlazingGroup | null {
  if (!isWindow(window)) return null;
  const host = glazingHost(window, all);
  if (!host) return null;
  const roofOf = glazingRoofPart(window, all);
  if (roofOf) {
    const part = all.find((element) => getHemieBundle(element)?.bundle_id === roofOf);
    if (getHemieBundle(part)?.kind !== 'conservatory') return null;
    const roofs = all.filter((element) => !isWindow(element) && partOfRoof(element) === roofOf);
    return { label: 'conservatory roof', windows: windowsIn(roofs, all), keys: ROOF_KEYS };
  }
  const tag = getHemieBundle(host);
  if (!tag || !tag.role.endsWith('-wall')) return null;
  if (tag.kind === 'conservatory') return { label: `conservatory wall '${host.name}'`, windows: windowsIn([host], all), keys: WALL_KEYS };
  if (tag.kind !== 'bay') return null;
  const walls = getHemieBundleMembers(all, tag.bundle_id).filter((m) => getHemieBundle(m)!.role.endsWith('-wall'));
  const front = tag.role === 'front-wall';
  const hosts = walls.filter((m) => (getHemieBundle(m)!.role === 'front-wall') === front);
  return { label: front ? 'bay front' : 'bay sides', windows: windowsIn(hosts, all), keys: WALL_KEYS };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** What a window holds for a shared key. A security risk is its value and whether the assessor chose it: the two are one choice. */
type Held = Readonly<{ value: unknown; chosen?: boolean }>;
const held = (window: Element | undefined, key: string): Held => ({
  value: window?.extra_json?.[key], ...(key === 'security_risk' && window ? { chosen: isSecurityRiskChosen(window) } : {}),
});

/**
 * The writes that give every window of a group the shared values a change set on one of them:
 * for each window in `changed` (by id) whose group key changed from `previous`, the other windows
 * of its group take that value (a removed value is removed). Two windows of one group changed to
 * different values in one write give nothing: neither is the one change to follow. A security
 * risk is followed when the assessor chose it or took the choice back (`_windowSecurityRiskUserOverride`),
 * the same value too, not when Vulcan derived it again. A window added to a group keeps its own values: if they differ from
 * the group's, the run refuses with a named fix.
 */
export function partGlazingFollowUps(
  changed: readonly string[],
  elementsById: Readonly<Record<string, Element>>,
  previous: Readonly<Record<string, Element>>,
): Record<string, Partial<Element>> {
  const all = Object.values(elementsById);
  const wanted = new Map<string, Map<string, Held>>();
  const conflicted = new Set<string>();
  for (const id of changed) {
    const window = elementsById[id];
    const before = previous[id];
    if (!window || !before) continue;
    const group = partGlazingGroup(window, all);
    if (!group || group.windows.length < 2) continue;
    for (const key of group.keys) {
      const [value, was] = [held(window, key), held(before, key)];
      if (same(value, was) || (key === 'security_risk' && !value.chosen && !was.chosen)) continue;
      for (const other of group.windows) {
        if (other.id === id) continue;
        const values = wanted.get(other.id) ?? new Map<string, Held>();
        const slot = `${other.id}\u0000${key}`;
        if (values.has(key) && !same(values.get(key), value)) conflicted.add(slot);
        values.set(key, value);
        wanted.set(other.id, values);
      }
    }
  }
  const out: Record<string, Partial<Element>> = {};
  for (const [id, values] of wanted) {
    if (changed.includes(id)) {
      // A window this write changed itself keeps what it was given for any key it changed.
      for (const key of [...values.keys()]) if (!same(held(elementsById[id], key), held(previous[id], key))) values.delete(key);
    }
    const extra: Record<string, unknown> = { ...elementsById[id]!.extra_json };
    let differs = false;
    let mark: Partial<Element> = {};
    for (const [key, next] of values) {
      if (conflicted.has(`${id}\u0000${key}`) || same(held(elementsById[id], key), next)) continue;
      const { value, chosen } = next;
      if (chosen !== undefined) mark = { _windowSecurityRiskUserOverride: chosen } as Partial<Element>;
      if (value === undefined) delete extra[key];
      else extra[key] = value;
      differs = true;
    }
    if (differs) out[id] = { extra_json: extra, ...mark } as Partial<Element>;
  }
  return out;
}

/** The words for a group's shared values, in form order. */
function sharedWords(keys: readonly string[]): string {
  const words = [
    ...(keys.includes('window_sections') ? ['opening type'] : []),
    ...(keys.includes('security_risk') ? ['security risk'] : []),
    ...(keys.some((key) => ['overhang', 'side_fin_left', 'side_fin_right', 'obstacle'].includes(key)) ? ['close shading'] : []),
  ];
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}` : words[0] ?? '';
}

/** "Bay front: HEM:EPC takes one opening type, ... A change here also changes 'A', 'B'." */
function groupSentence(group: PartGlazingGroup, others: readonly Element[]): string {
  const label = group.label.charAt(0).toUpperCase() + group.label.slice(1);
  return `${label}: HEM:EPC takes one ${sharedWords(group.keys)}. A change here also changes ${others.map((w) => `'${w.name}'`).join(', ')}.`;
}

/**
 * What the window form says for a window in a group of two or more: the group takes one of these
 * values, and a change on this window also changes the others (`partGlazingFollowUps`). Null
 * for any other window.
 */
export function partGlazingNote(window: Element, all: readonly Element[]): string | null {
  const group = partGlazingGroup(window, all);
  const others = group?.windows.filter((w) => w.id !== window.id) ?? [];
  if (!group || !others.length) return null;
  return groupSentence(group, others);
}

/**
 * What multi-select says when a change to `selected` also changes windows outside the selection:
 * the other windows of their bay or conservatory groups, one line per group. Empty when there are none.
 */
export function partGlazingBulkNote(selected: readonly Element[], all: readonly Element[]): string[] {
  const chosen = new Set(selected.map((w) => w.id));
  const notes = new Map<string, string>();
  for (const window of selected) {
    const group = partGlazingGroup(window, all);
    const others = group?.windows.filter((w) => !chosen.has(w.id)) ?? [];
    if (!group || !others.length || notes.has(group.label)) continue;
    notes.set(group.label, groupSentence(group, others));
  }
  return [...notes.values()];
}
