// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { hemieBandDefaults } from './fabricPreset';
import { getElementShape } from './shapeUtils';

const WALL_TYPES: ReadonlySet<string> = new Set([
  'BuildingElementOpaque',
  'BuildingElementPartyWall',
  'BuildingElementAdjacentUnconditionedSpace_Simple',
]);

type RawTag = {
  kind?: unknown; bundle_id?: unknown; role?: unknown; host_wall?: unknown; part?: unknown; run_on?: unknown;
  conservatory_type?: unknown; adjacent_space_type?: unknown; parameters?: { use?: unknown };
};

const rawTag = (element: Element): RawTag | undefined => element.extra_json?.hemie_bundle as RawTag | undefined;

/** The converter's `bundles::tag`: a tag with its kind, bundle id, role and host wall. */
const fullTag = (element: Element): RawTag | undefined => {
  const t = rawTag(element);
  return t && typeof t.kind === 'string' && typeof t.bundle_id === 'string' && typeof t.role === 'string'
    && typeof t.host_wall === 'string' ? t : undefined;
};

/** The converter's `wall_kind`: an opaque, party or sheltered wall line, not a door or a dormer's wall. */
const isWallKind = (element: Element): boolean => WALL_TYPES.has(element.type)
  && getElementShape(element) === 'line'
  && (element as { is_external_door?: boolean }).is_external_door !== true
  && !element.extra_json?.dormer_bundle;

const hostName = (element: Element): string | undefined => {
  const e = element as { linked_wall?: unknown; parent_element?: unknown };
  const name = typeof e.linked_wall === 'string' && e.linked_wall ? e.linked_wall : e.parent_element;
  return typeof name === 'string' && name ? name : undefined;
};

/** The converter's `bundles::left_out`: the elements of a separated or unheated conservatory, a bay roof's piece over the loft, their roof parts and what they host. */
function leftOut(elements: readonly Element[]): Set<string> {
  const out = new Set<string>();
  for (const element of elements) {
    const t = fullTag(element);
    if (t?.kind === 'conservatory' && (t.conservatory_type === 'separated' || t.conservatory_type === 'unheated')) out.add(element.name);
    if (rawTag(element)?.run_on === 'loft') out.add(element.name);
  }
  const left = new Set<unknown>();
  for (const element of elements) {
    const id = out.has(element.name) ? fullTag(element)?.bundle_id : undefined;
    if (id !== undefined) left.add(id);
  }
  for (const element of elements) {
    const t = rawTag(element);
    if (t?.kind === 'roof' && typeof t.part === 'string' && left.has(t.part)) out.add(element.name);
  }
  for (const element of elements) {
    const host = hostName(element);
    if (host && out.has(host)) out.add(element.name);
  }
  return out;
}

/**
 * The converter's `bundles::conservatory_hosts`: the host wall of each non-separated conservatory
 * the editor did not split, and of each unheated one that states its unheated space.
 */
function conservatoryHosts(elements: readonly Element[]): Set<string> {
  const hosts = new Set<string>();
  const ids = new Map<string, RawTag>();
  const members = new Map<string, Element>();
  const hostWalls = new Map<string, Element>();
  const splitIds = new Set<unknown>();
  for (const element of elements) {
    const t = fullTag(element);
    if (t?.kind === 'conservatory' && !ids.has(t.bundle_id as string)) ids.set(t.bundle_id as string, t);
    if (t && typeof t.role === 'string') {
      const key = `${String(t.bundle_id)}\u0000${t.role}`;
      if (!members.has(key)) members.set(key, element);
    }
    const split = element.extra_json?.hemie_host_split as { bundle_id?: unknown; piece?: unknown } | undefined;
    if (split) splitIds.add(split.bundle_id);
    if (!hostWalls.has(element.name) && isWallKind(element) && !t && split?.piece !== 'strip') hostWalls.set(element.name, element);
  }
  for (const [id, first] of ids) {
    const member = (role: string) => members.get(`${id}\u0000${role}`);
    const front = member('front-wall');
    const left = member('left-wall');
    if (!left || !front || !member('right-wall') || !member('floor')) continue;
    if (first.conservatory_type === 'non-separated') {
      if (splitIds.has(id)) continue;
    } else if (first.conservatory_type !== 'unheated' || typeof fullTag(left)?.adjacent_space_type !== 'string') {
      continue;
    }
    const named = (name: string | undefined) => (name === undefined ? undefined : hostWalls.get(name));
    const parent = (front as { parent_element?: unknown }).parent_element;
    const host = named(fullTag(front)?.host_wall as string) ?? named(typeof parent === 'string' ? parent : undefined);
    if (host) hosts.add(host.name);
  }
  return hosts;
}

/**
 * A wall line the existing-building converter holds to its wall pitch range: a `wall_kind` wall
 * that reaches the pitch check in `hemie.rs` `convert`. Not a host wall's strip over a bay, a bay's wall, a roof part's cheek wall,
 * a gable under a vaulted roof part, an element `left_out` drops, or a conservatory's host wall.
 * `elements` is the whole model. The table `wall_pitch_rule.json` (vulcan-model-transform
 * `tests/fixtures`) holds this rule to the conversion's.
 */
export function takesExistingWallPitch(element: Element, elements: readonly Element[]): boolean {
  if (!isWallKind(element)) return false;
  // `rejoin_bay_spans` drops the strip of a host wall the editor kept over a bay.
  const split = element.extra_json?.hemie_host_split as { bundle_id?: unknown; piece?: unknown } | undefined;
  if (typeof split?.bundle_id === 'string' && split.piece === 'strip') return false;
  const tag = fullTag(element);
  if (tag?.kind === 'bay' && (tag.role as string).endsWith('-wall')) return false;
  const raw = rawTag(element);
  if (raw?.kind === 'roof') {
    if (typeof raw.part === 'string' && typeof raw.role === 'string' && raw.role.startsWith('cheek:')) return false;
    if (elements.some((other) => {
      const o = rawTag(other);
      return o?.bundle_id === raw.bundle_id && o?.parameters?.use === 'vaulted';
    })) return false;
  }
  return !leftOut(elements).has(element.name) && !conservatoryHosts(elements).has(element.name);
}

/**
 * Why an existing building cannot take `pitch` on `targets`, or undefined when it can: the range
 * sentence, then `fix`. The range is the converter's (`hemie_band_defaults` `wall_pitch_deg`); until
 * the host has the converter's rules the field takes any pitch, and the run's own check names a
 * wrong one.
 */
export function existingWallPitchRefusal(
  pitch: number,
  existingBuilding: boolean,
  targets: readonly Element[],
  elements: readonly Element[],
  fix: string,
): string | undefined {
  if (!existingBuilding || !targets.some((element) => takesExistingWallPitch(element, elements))) return undefined;
  const range = hemieBandDefaults()?.wall_pitch_deg;
  if (!range || (pitch > range.exclusive_minimum && pitch <= range.maximum)) return undefined;
  return `The existing-building EPC takes a wall pitch over ${range.exclusive_minimum}° and up to ${range.maximum}°. ${fix}`;
}

/**
 * The single-wall Pitch field's refusal (`wallShared.tsx`). 0 and 180 make the line a flat surface
 * there, so the field takes them; the fix names that.
 */
export function wallPitchFieldRefusal(
  pitch: number,
  existingBuilding: boolean,
  element: Element | undefined,
  elements: readonly Element[],
): string | undefined {
  if (!element || pitch === 0 || pitch === 180) return undefined;
  return existingWallPitchRefusal(pitch, existingBuilding, [element], elements,
    'To make a flat surface, type 0 (facing up) or 180 (facing down). For a sloped surface, draw a roof.');
}
