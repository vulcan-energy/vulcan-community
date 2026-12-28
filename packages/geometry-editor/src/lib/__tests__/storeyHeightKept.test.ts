// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Element, Floor } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { fakeFabricPresetRules } from './fakeFabricPresets';
import { setFabricPresetRules } from '../fabricPreset';
import * as faces from '../spaceInference/polygonizeInteriorFaces';
import { getStrictStoreyHeight, wallUnderFloorAbove, withEffectiveStoreyHeights } from '../zoneDerivation';

type P = [number, number];

/** A repeatable random number source (mulberry32). */
function randomFrom(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const floors: Floor[] = [0, 1, 2].map((zIndex) => ({ id: `f${zIndex}`, name: String(zIndex), zIndex, height: 0, isRoofSpace: false }));

const box = (name: string, z: number, [x, y]: P, w: number, d: number, height: number, turn: number): Element[] => {
  const at = ([a, b]: P) => ({ x: a * Math.cos(turn) - b * Math.sin(turn), y: a * Math.sin(turn) + b * Math.cos(turn), z });
  const corners: P[] = [[x, y], [x + w, y], [x + w, y + d], [x, y + d]];
  return corners.map((corner, i) => ({
    id: `${name}-${i}`, name: `${name}-${i}`, type: 'BuildingElementOpaque', pitch: 90, height, parent_element: null,
    coordinates: [at(corner), at(corners[(i + 1) % 4]!)],
  } as unknown as Element));
};

/** A house of three storeys, each no larger than the one below, with a taller extension beside it, at any bearing. */
function randomHouse(random: () => number): Element[] {
  const turn = random() * Math.PI;
  const [w, d] = [5 + random() * 6, 5 + random() * 6];
  return [
    ...box('ground', 0, [0, 0], w, d, 2.4 + random(), turn),
    ...box('extension', 0, [w, 0], 2 + random() * 3, d, 3.4 + random(), turn),
    ...box('first', 1, [0, 0], w * (0.4 + 0.6 * random()), d, 2.3 + random(), turn),
    ...box('second', 2, [0, 0], w * 0.4, d * (0.4 + 0.6 * random()), 2.2 + random(), turn),
  ];
}

const answers = (elements: Element[], stack = floors) => ({
  stack: withEffectiveStoreyHeights(stack, elements).map((floor) => floor.height),
  strict: stack.map((floor) => getStrictStoreyHeight(floor, elements)),
  under: elements.map((element) => wallUnderFloorAbove(element, elements)),
});

/** The answers with no kept plan: a house with another number of elements is read first, then copies of these elements. */
const freshAnswers = (elements: Element[], stack = floors) => {
  const other = box('other', 0, [0, 0], 5, 5, 2.4, 0);
  answers(elements.length === other.length ? other.slice(1) : other);
  return answers(structuredClone(elements), stack);
};

describe('a storey height is worked out once for the same elements', () => {
  it('the same elements in a new list do not join the walls into outlines again', () => {
    const elements = randomHouse(randomFrom(1));
    const joins = vi.spyOn(faces, 'extractInteriorFaces');
    const first = answers(elements);
    expect(joins).toHaveBeenCalled();
    joins.mockClear();
    expect([1, 2, 3].map(() => answers([...elements]))).toEqual([first, first, first]);
    expect(joins).not.toHaveBeenCalled();
    joins.mockRestore();
  });

  it('a wall on the same plan is not tested against the storey above again', () => {
    const elements = randomHouse(randomFrom(3));
    let reads = 0;
    const wall = elements[0]!;
    const [start, end] = wall.coordinates;
    const { x } = start!;
    elements[0] = { ...wall, coordinates: [{ ...start!, get x() { reads += 1; return x; } }, end!] } as Element;
    const first = wallUnderFloorAbove(elements[0], elements);
    expect(reads).toBeGreaterThan(0);
    reads = 0;
    expect(wallUnderFloorAbove(elements[0], [...elements])).toBe(first);
    expect(reads).toBe(0);
  });

  it('an edit gives the answers of a model that was never read before', () => {
    const random = randomFrom(2);
    for (let plan = 0; plan < 60; plan += 1) {
      let elements = randomHouse(random);
      for (let edit = 0; edit < 6; edit += 1) {
        answers(elements);
        const picked = elements[Math.floor(random() * elements.length)]!;
        const kind = random();
        const box = picked.name.split('-')[0]!;
        const by = random() * 2;
        elements = kind < 0.3 ? elements.filter((element) => element !== picked)
          : kind < 0.6 ? elements.map((element) => (element.name.startsWith(box) ? { ...element, height: 2 + by } as Element : element))
            : elements.map((element) => (element.name.startsWith(box)
              ? { ...element, coordinates: element.coordinates.map((c) => ({ ...c, x: c.x + by })) } as Element : element));
        const kept = answers(elements);
        expect(kept, `plan ${plan}, edit ${edit}`).toEqual(freshAnswers(elements));
      }
    }
  });

  it('an edit that leaves the coordinates as they are is read: walls laid flat carry no storey', () => {
    const elements = randomHouse(randomFrom(4));
    const before = answers(elements);
    const edited = elements.map((element) => (element.name.startsWith('first') ? { ...element, pitch: 45 } as Element : element));
    const kept = answers(edited);
    expect(kept).not.toEqual(before);
    expect(kept).toEqual(freshAnswers(edited));
  });

  it('a list changed after its read does not give its old answers to a new list', () => {
    const list = randomHouse(randomFrom(5));
    // A wall first: a storey height reads the ground storey in a list of its own.
    expect(wallUnderFloorAbove(list[0]!, list)).toBe(true);
    list.forEach((element, i) => { if (element.name.startsWith('first')) list[i] = { ...element, pitch: 45 } as Element; });
    const kept = answers([...list]);
    expect(kept.under[0]).toBe(false);
    expect(kept).toEqual(freshAnswers(list));
  });

  it('an opened file gives the answers of a model that was never read before: no open changes an element after a read', () => {
    setFabricPresetRules(fakeFabricPresetRules);
    const fixtures = resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures');
    let opened = 0;
    for (const name of readdirSync(fixtures, { recursive: true }).map(String).filter((file) => file.endsWith('.csv')).sort()) {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      try {
        store.getState().loadFromCSV(readFileSync(join(fixtures, name), 'utf8'));
      } catch {
        continue; // Converter-only files with no drawing: `openFixWriterStamp.test.ts` lists them.
      }
      opened += 1;
      const { elementsById, floors: stack } = store.getState();
      const elements = Object.values(elementsById) as Element[];
      const kept = answers(elements, stack);
      expect(kept, name).toEqual(freshAnswers(elements, stack));
    }
    expect(opened).toBeGreaterThan(50);
    // About 5 s alone: some 100 fixtures open, which takes longer beside the rest of the suite.
  }, 60_000);
});
