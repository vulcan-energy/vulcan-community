// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import type { Element } from '../../geometry/types';

describe('a pipe states a length apart from its line', () => {
  const setup = (length: number) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const id = store.getState().addElement({
      name: 'Pipe', type: 'WaterPipework', pipework_type: 'primary', location: 'internal', simplified_pipework: false,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }], length, isPlaceholder: false,
    } as never) as unknown as string;
    const pipe = () => store.getState().elementsById[id] as Element & { length: number };
    const moveEnd = () => store.getState().updateElement(id, { coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }] } as Partial<Element>);
    return { store, id, pipe, moveEnd };
  };

  it('a length written with the line unchanged stays', () => {
    const { store, id, pipe } = setup(3);
    store.getState().updateElement(id, { coordinates: pipe().coordinates, length: 8 } as Partial<Element>);
    expect(pipe().length).toBe(8);
    expect(pipe().coordinates.map((c) => c.x)).toEqual([0, 3]);
  });

  it('moving an end sets the length from the line when the length was the line', () => {
    const { pipe, moveEnd } = setup(3);
    moveEnd();
    expect(pipe().length).toBe(4);
  });

  it('moving an end keeps a stated length that differed from the line', () => {
    const { pipe, moveEnd } = setup(8);
    moveEnd();
    expect(pipe().length).toBe(8);
  });

  it('dragging an end keeps a stated length too', () => {
    const { store, id, pipe } = setup(8);
    store.getState().commitVertexPositionUpdates([{ elementId: id, vertexIndex: 1, newPosition: { x: 5, y: 0, z: 0 } }]);
    expect(pipe().coordinates[1].x).toBe(5);
    expect(pipe().length).toBe(8);
  });

  it('turning the pipe keeps a stated length, and a length equal to the line is still the line', () => {
    const stated = setup(8);
    stated.store.getState().rotateSelectedElements([stated.id], 90);
    expect(stated.pipe().coordinates[0]!.x).not.toBe(0);
    expect(stated.pipe().length).toBe(8);

    const drawn = setup(3);
    drawn.store.getState().rotateSelectedElements([drawn.id], 90);
    expect(drawn.pipe().length).toBe(3);
  });

  it('mirroring the pipe keeps a stated length', () => {
    const { store, id, pipe } = setup(8);
    const before = pipe()._v;
    store.getState().mirrorSelectedElements([id], 'left-right');
    expect(pipe()._v).not.toBe(before);
    expect(pipe().length).toBe(8);
  });
});
