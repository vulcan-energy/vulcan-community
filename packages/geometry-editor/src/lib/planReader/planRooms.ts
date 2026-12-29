// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The types of the rooms that a floor plan names, on the spaces that the drawn walls enclose.

import type { GeometryState } from '../../stores/geometryStore';
import type { PlanPoint } from '../polygonWinding';
import { pointInPolygon } from '../spaceInference';
import { calculateDerivedFloorArea } from '../zoneDerivation';

/** The rooms and the drawn floors have the same area when they are this close. */
const SAME_AREA_M2 = 0.5;

/** Room types by the words that a plan uses for them. */
const ROOM_WORDS: ReadonlyArray<readonly [type: string, words: RegExp]> = [
  ['living_room', /\b(living|lounge|sitting|family room|drawing room|snug|reception)\b/i],
  ['kitchen', /\bkitchen\b/i],
  ['bedroom', /\b(bedrooms?|bed)( ?\d)?\b/i],
  ['bathroom', /\b(bath(room)?|shower( ?room)?|en-? ?suite)\b/i],
  ['wc', /\b(wc|w\.c\.?|toilet)\b/i],
  ['utility', /\butility\b/i],
  ['hall', /(?<!dining )\b(hall|hallway|landing)\b/i],
  ['home_office', /\b(study|office)\b/i],
];
const STORE_WORDS = /\b(store|storage|cupboard|cpd)\b/i;
/** These name a room only when nothing above does: a kitchen with a dining table is a kitchen, a hall with a cloaks cupboard a hall. */
const LESSER_WORDS: typeof ROOM_WORDS = [
  ['other_habitable', /\bdining\b/i],
  ['wc', /\b(cloaks?|cloakroom)\b/i],
  ['other', STORE_WORDS],
];

/** One name that ends in a store word: "Bath store", not "Bedroom 3 / Store". */
const STORE_NAME = /^[^/&,+]*\b(store|storage|cupboard|cpd)\b/i;
/** What is on another floor, or over something in the room. */
const NOT_HERE = /\b(over|above|below)\b/i;

/** The one room type that the words in a room name, or undefined: none does, or they name two (open plan, or a wall not read). */
export function roomTypeOf(texts: string[]): string | undefined {
  if (texts.some((text) => /\bvoid\b/i.test(text))) return undefined;
  const here = texts.filter((text) => !NOT_HERE.test(text));
  const rooms = here.filter((text) => !STORE_NAME.test(text));
  for (const [list, names] of [[ROOM_WORDS, rooms], [LESSER_WORDS, here]] as const) {
    const types = list.filter(([, words]) => names.some((text) => words.test(text)));
    if (types.length) return types.length === 1 ? types[0][0] : undefined;
  }
  return undefined;
}

/**
 * Finds the spaces of floor `floorZ`, and of the zone's floors that have none, from the walls as the Space Labeller does, and
 * gives each one on `floorZ` that has no type the type that the plan's words in it name. Another floor's spaces stay as they are.
 * Undefined when the plan names no room and the zone has no spaces: the Space Labeller then finds them when it opens.
 * Nothing is written when the spaces would take the place of a typed floor area ('typed'), or when the zone's first ones are
 * less than its drawn floors, as a room is open to the outside ('open').
 */
export function labelRooms(store: { getState: () => GeometryState }, zoneId: string, floorZ: number, words: Array<PlanPoint & { text: string }>): { rooms: number; typed: number; untyped: number } | { problem: 'typed' | 'open' } | undefined {
  const spaces = () => Object.values(store.getState().spaceLabelsById).filter((label) => label.zoneId === zoneId);
  const before = spaces();
  if (!before.length && !words.some(({ text }) => roomTypeOf([text]))) return undefined;
  const zone = () => store.getState().zones.find(({ id }) => id === zoneId)!;
  if (zone()._floorAreaUserOverride) return { problem: 'typed' };
  return store.getState().allOrNothing(() => {
    const storeys = store.getState().floors.map(({ zIndex }) => zIndex).filter((z) => z === floorZ || !before.some(({ storey }) => storey === z));
    store.getState().syncInferredSpaceLabelsForZone(zoneId, { storeys });
    const rooms = spaces().filter((label) => label.storey === floorZ);
    let typed = 0;
    let untyped = 0;
    for (const room of rooms) {
      if (room.room_type) continue;
      const type = roomTypeOf(words.filter((word) => pointInPolygon(word, room.coordinates)).map(({ text }) => text));
      if (type) {
        store.getState().updateSpaceLabel(room.id, { room_type: type });
        typed++;
      } else untyped++;
    }
    // The zone takes its area from the spaces when the types are on them.
    const { floorArea } = calculateDerivedFloorArea(zoneId, Object.values(store.getState().elementsById));
    if (!before.length && Math.abs((zone().floorArea ?? 0) - floorArea) > SAME_AREA_M2) return { problem: 'open' as const };
    return { rooms: rooms.length, typed, untyped };
  });
}
