// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { missingModelRule } from './windowOpenArea';

/**
 * The rooms in the roof of a drawn model. The rule (heated slopes rest on the heads of a group of
 * walls) lives once, in Rust (`vulcan-model-transform` `hemie.rs` `roof_rooms`); a host whose WASM
 * carries it registers it here (`rooms_in_roof`, through `registerModelRules`), and the editor reads the
 * converter's own answer. Without it, reading the rooms throws: there is no second rule to guess with.
 * method-note: epc-room-in-roof-drawn
 */

/** What the space under a heated roof is: a room in the roof, or the storey below it, whose ceiling the slopes are. */
export type RoofUse = 'room' | 'vaulted';

/**
 * A roof whose slopes state their Use and that no roof part holds: the height its space starts at (m above ground), and the
 * plan of a room's floor, in pieces.
 */
export type DetachedRoof<Slope = Element> = Readonly<{ use: RoofUse; level: number; slopes: readonly Slope[]; floor: number; plan: ReadonlyArray<ReadonlyArray<readonly [number, number]>> }>;

/** The WASM's `rooms_in_roof`: a JSON list of elements in, `{rooms, level}` JSON out, as documented there. */
export type RoomsInRoofRule = (elementsJson: string) => string;

/**
 * A room in the roof: the floor its walls are on, its walls, whether it is the top floor's room, over every part of the
 * storey under it, and whether it stands on its own walls' outline, as a storey does (`hemie.rs` `RoofRoom` `own_plan`).
 */
export interface RoofRoomWalls { level: number; walls: Element[]; topFloor: boolean; ownPlan: boolean }

type Answer = Readonly<{ rooms: readonly Readonly<{ level: number; walls: readonly number[]; top_floor: boolean; own_plan: boolean }>[]; level: number | null; roof_walls?: readonly number[]; walls_under_use?: readonly number[]; roofs?: readonly DetachedRoof<number>[] }>;

let rule: RoomsInRoofRule | null = null;
// A model is asked about many times over between edits (each wall's floor zone): the last answer, by its exact question.
let last: { question: string; answer: Answer } | null = null;

/** Registers the converter's rule (the WASM's `rooms_in_roof`); null removes it. */
export function setRoomsInRoofRule(next: RoomsInRoofRule | null): void {
  rule = next;
  last = null;
}

export const hasRoomsInRoofRule = (): boolean => rule !== null;

/** The columns the rule reads, where the element states one itself or in its `extra_json`. */
const COLUMNS = ['height', 'pitch', 'is_unheated_pitched_roof', 'is_external_door', 'floor_type', 'geometry_face', 'hemie_bundle', 'roof_use'] as const;

/** The element as the converter reads its saved row. */
function asRow(element: Element): Record<string, unknown> {
  const own = element as unknown as Record<string, unknown>;
  const extra = (element.extra_json ?? {}) as Record<string, unknown>;
  const value = (key: string) => {
    const column = own[key];
    return column !== undefined && column !== null && column !== '' ? column : extra[key];
  };
  return {
    type: element.type,
    coords: element.coordinates.map((p) => [p.x, p.y, p.z ?? 0]),
    // The editor keeps some types' base as `_base_height`, which Save writes in the base_height column.
    base_height: value('base_height') ?? own._base_height,
    ...Object.fromEntries(COLUMNS.map((key) => [key, value(key)])),
    ...(extra.dormer_bundle ? { extra_json: { dormer_bundle: extra.dormer_bundle } } : {}),
  };
}

function ask(elements: readonly Element[]): { drawn: readonly Element[]; answer: Answer } {
  const drawn = elements.filter((element) => (element.coordinates?.length ?? 0) >= 2);
  // With no sloped plane drawn there is no slope to ask about: a blank document opens before the rules arrive, and a
  // tool with no WASM reads a model with flat roofs only.
  if (!drawn.some((element) => element.type === 'BuildingElementOpaque' && element.coordinates.length >= 3 && element.pitch !== 0)) {
    return { drawn, answer: { rooms: [], level: null } };
  }
  if (!rule) throw missingModelRule('rooms_in_roof', 'This host cannot find the rooms in the roof');
  const question = JSON.stringify(drawn.map(asRow));
  if (last?.question !== question) last = { question, answer: JSON.parse(rule(question)) as Answer };
  return { drawn, answer: last.answer };
}

/** The rooms in the roof, lowest floor first. */
export function roomsInRoof(elements: readonly Element[]): RoofRoomWalls[] {
  const { drawn, answer } = ask(elements);
  return answer.rooms.map((room) => ({ level: room.level, walls: room.walls.map((index) => drawn[index]!), topFloor: room.top_floor, ownPlan: room.own_plan }));
}

/**
 * The rooms whose floor zone is not a storey's: over the storey under them, not over their own walls' outline only.
 * The floor zone rule (`wallUnderFloorAbove`) reads these for every model, new or existing, so no drawn wall's height
 * depends on the building type.
 */
export const roomsOverStorey = (elements: readonly Element[]): RoofRoomWalls[] => roomsInRoof(elements).filter((room) => !room.ownPlan);

/** The top floor's level when every wall on it is a room in the roof's. */
export const roomInRoofLevel = (elements: readonly Element[]): number | undefined => ask(elements).answer.level ?? undefined;

/**
 * The walls that are the roof's, not a storey's, by the Use of the slopes over them (`roof_use`, which Detach keeps): a
 * gable under a vaulted ceiling, and a wall above a lower slope. A roof part's own are read from its roles.
 */
export const wallsOfRoofUse = (elements: readonly Element[]): ReadonlySet<Element> => {
  const { drawn, answer } = ask(elements);
  return new Set((answer.roof_walls ?? []).map((index) => drawn[index]!));
};

/** The roofs whose slopes state a Use (`roof_use`), each as the converter groups them. */
export const detachedRoofs = (elements: readonly Element[]): DetachedRoof[] => {
  if (!elements.some((element) => element.extra_json?.roof_use)) return [];
  const { drawn, answer } = ask(elements);
  return (answer.roofs ?? []).map((roof) => ({ ...roof, slopes: roof.slopes.map((index) => drawn[index]!) }));
};

/** The walls under slopes that state a Use (`roof_use`): the room's as well as the roof's. A roof part's own carry its tag. */
export const wallsUnderRoofUse = (elements: readonly Element[]): ReadonlySet<Element> => {
  const { drawn, answer } = ask(elements);
  return new Set((answer.walls_under_use ?? []).map((index) => drawn[index]!));
};
