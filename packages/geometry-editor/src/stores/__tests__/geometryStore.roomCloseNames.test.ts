// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { buildOutwardRoomWallSegments } from '../../lib/polygonWinding';
import { createGeometryStore } from '../geometryStore';
import type { Element } from '../../geometry/types';

// A room drawn clockwise: each wall faces in until the room closes, and then every wall turns to
// face out in one change. No wall keeps a number from a name that another wall gives up.
it('a room drawn clockwise names each wall by its direction, with no number', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const corners = [{ x: 0, y: 0 }, { x: 0, y: 4 }, { x: 5, y: 4 }, { x: 5, y: 0 }];
  const zoneId = store.getState().zones[0]?.id ?? '';
  const wallIds = corners.slice(1).map((end, i) => {
    const id = store.getState().createPlaceholderElement(zoneId, 'BuildingElementOpaque');
    const start = corners[i]!;
    store.getState().updateElement(id, { coordinates: [{ ...start, z: 0 }, { ...end, z: 0 }] } as Partial<Element>);
    return id;
  });
  const segments = buildOutwardRoomWallSegments(corners, 0);
  store.getState().updateElementsBulk(Object.fromEntries(wallIds.map((id, i) => [id, { coordinates: segments[i] } as Partial<Element>])));
  const last = store.getState().createPlaceholderElement(zoneId, 'BuildingElementOpaque');
  store.getState().updateElement(last, { coordinates: segments[3] } as Partial<Element>);

  const names = [...wallIds, last].map((id) => store.getState().elementsById[id]!.name);
  expect(names.sort()).toEqual(['Wall (E)', 'Wall (N)', 'Wall (S)', 'Wall (W)']);
});
