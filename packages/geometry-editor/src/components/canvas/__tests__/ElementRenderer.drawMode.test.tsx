// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// While a shape is drawn, the element that is still selected shows no handle and does not move: a handle over
// the plan took the click of the new shape's corner (Done leaves an element selected), or its corner moved.
import type { ReactNode } from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createGeometryStore, GeometryStoreProvider } from '../../../stores/geometryStore';
import type { Element } from '../../../geometry/types';
import { buildGeometrySnapCache } from '../../../lib/snapUtils';
import { ElementRenderer } from '../ElementRenderer';
import { readCanvasElementPalette, readCanvasInteractionPalette } from '../elementRendererPalette';
import { createSnapFeedbackSignal } from '../snapFeedbackSignal';

vi.mock('react-konva', () => {
  const Node = ({ name, draggable, children }: { name?: string; draggable?: boolean; children?: ReactNode }) => (
    <div data-name={name} data-draggable={String(draggable === true)}>{children}</div>
  );
  return Object.fromEntries(
    ['Group', 'Line', 'Circle', 'Rect', 'Text', 'Arrow', 'Path', 'Shape', 'Image', 'Ring', 'Arc', 'Wedge', 'RegularPolygon', 'Label', 'Tag']
      .map((kind) => [kind, Node]),
  );
});

const square = [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 3, z: 0 }, { x: 0, y: 3, z: 0 }];
const elements = {
  slope: { id: 'slope', name: 'S', type: 'BuildingElementOpaque', pitch: 45, coordinates: square.map((p, i) => ({ ...p, z: i > 1 ? 3 : 0 })) },
  flat: { id: 'flat', name: 'Roof', type: 'BuildingElementOpaque', pitch: 0, coordinates: square },
  wall: { id: 'wall', name: 'W', type: 'BuildingElementOpaque', pitch: 90, coordinates: square.slice(0, 2) },
  lamp: { id: 'lamp', name: 'Light', type: 'Lighting', coordinates: square.slice(0, 1) },
} as unknown as Record<string, Element>;

function handles(id: string, drawMode: 'none' | 'polygon') {
  const byId = { [id]: elements[id]! };
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const { container } = render(
    <GeometryStoreProvider store={store}>
      <ElementRenderer
        element={elements[id]!} elementsById={byId} elementIds={[id]} nameToId={{}} isSelected drawMode={drawMode}
        scale={1} panOffset={{ x: 0, y: 0 }} canvasCenter={{ x: 0, y: 0 }} currentFloorZ={0} floors={[]}
        updateElement={vi.fn()} handleElementClick={vi.fn()} selection={{ type: 'element', id }}
        snapCache={buildGeometrySnapCache(byId)} snapFeedbackSignal={createSnapFeedbackSignal()}
        canvasElementPalette={readCanvasElementPalette()} canvasInteractionPalette={readCanvasInteractionPalette()}
      />
    </GeometryStoreProvider>,
  );
  return container.querySelectorAll('[data-draggable="true"]').length;
}

describe('a selected element while another shape is drawn', () => {
  // A wall has its two ends and its direction arrow; a light moves as a whole.
  it.each([['slope', 4], ['flat', 4], ['wall', 3], ['lamp', 1]])('%s: handles to edit it (%i), and none while drawing', (id, count) => {
    expect(handles(id, 'none')).toBe(count);
    expect(handles(id, 'polygon')).toBe(0);
  });
});
