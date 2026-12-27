// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The editor's tests stand in for the converter's room in the roof rule (`fakeRoomsInRoof.ts`). This holds
 * the stand-in to the Rust rule's answers: `vulcan-model-transform` `tests/rooms_in_roof_parity.rs`
 * checks the table against Rust and rewrites it with ROOMS_IN_ROOF_PARITY_WRITE=1. The saved models
 * also hold what the editor sends (`roomsInRoof.ts`) to what the converter reads from the same file.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Element } from '../../geometry/types';
import { parseCsvToGeometry } from '../../geometry/io/parseCsvToGeometry';
import { roomInRoofLevel, roomsInRoof, setRoomsInRoofRule } from '../roomsInRoof';
import { expectModelRules, ModelRulesPending } from '../windowOpenArea';
import { fakeRoomsInRoof } from './fakeRoomsInRoof';

type Expected<Wall> = { rooms: { level: number; top_floor: boolean; own_plan: boolean; walls: Wall[] }[]; level: number | null };
const fixtures = resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures');
const table = JSON.parse(readFileSync(resolve(fixtures, 'rooms_in_roof_parity.json'), 'utf8')) as {
  fixtures: Record<string, Expected<string>>;
  cases: { id: string; elements: unknown[]; expected: Expected<number> }[];
};
const elementsOf = (fixture: string) => parseCsvToGeometry(readFileSync(resolve(fixtures, fixture), 'utf8')).elements;

describe("the room in the roof stand-in gives the Rust rule's answers", () => {
  it('has the cases', () => {
    expect(table.cases.length).toBeGreaterThan(20);
    expect(Object.keys(table.fixtures).length).toBeGreaterThan(20);
  });

  it.each(table.cases.map((item) => [item.id, item] as const))('%s', (_id, item) => {
    expect(JSON.parse(fakeRoomsInRoof(JSON.stringify(item.elements)))).toEqual(item.expected);
  });

  it.each(Object.entries(table.fixtures))('%s, as the editor opens it', (fixture, expected) => {
    const elements = elementsOf(fixture);
    expect({
      rooms: roomsInRoof(elements).map((room) => ({ level: room.level, top_floor: room.topFloor, own_plan: room.ownPlan, walls: room.walls.map((wall) => wall.name).sort() })),
      level: roomInRoofLevel(elements) ?? null,
    }).toEqual(expected);
  });
});

describe('without the converter rule', () => {
  const elements = elementsOf('rooms_per_part/extension_room.csv');
  afterEach(() => {
    expectModelRules(false);
    setRoomsInRoofRule(fakeRoomsInRoof);
  });

  it('refuses to guess when no host registered it, and is pending while a host loads it', () => {
    setRoomsInRoofRule(null);
    expect(() => roomsInRoof(elements)).toThrow('This host cannot find the rooms in the roof: register rooms_in_roof.');
    expectModelRules();
    expect(() => roomInRoofLevel(elements)).toThrow(ModelRulesPending);
  });

  it('a model with no roof plane has no room to ask about, so a blank document opens before the rule arrives', () => {
    setRoomsInRoofRule(null);
    expect(roomsInRoof([])).toEqual([]);
    expect(roomInRoofLevel(elements.filter((element) => element.coordinates.length === 2) as Element[])).toBeUndefined();
  });

  it('a model with flat roofs only has no room to ask about either, as the rule answers', () => {
    const flat = table.cases.filter(({ elements }) => {
      const planes = (elements as { type: string; coords: unknown[]; pitch?: number }[]).filter((e) => e.type === 'BuildingElementOpaque' && e.coords.length >= 3);
      return planes.length > 0 && planes.every((e) => e.pitch === 0);
    });
    expect(flat.length).toBeGreaterThan(0);
    for (const { expected } of flat) expect(expected).toEqual({ rooms: [], level: null });
    setRoomsInRoofRule(null);
    expect(roomsInRoof(elements.filter((e) => e.coordinates.length === 2 || (e as { pitch?: number }).pitch === 0) as Element[])).toEqual([]);
  });

  it('asks again only when an element changes', () => {
    const rule = vi.fn(fakeRoomsInRoof);
    setRoomsInRoofRule(rule);
    roomsInRoof(elements);
    roomInRoofLevel([...elements]);
    expect(rule).toHaveBeenCalledTimes(1);
    roomsInRoof(elements.map((element) => (element.name === 'Roof 2 Ext N knee wall' ? { ...element, height: 5 } as Element : element)));
    expect(rule).toHaveBeenCalledTimes(2);
  });
});
