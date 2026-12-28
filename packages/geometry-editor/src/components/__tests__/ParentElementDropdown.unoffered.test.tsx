// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { ParentElementDropdown } from '../ParentElementDropdown';

afterEach(cleanup);

// A saved host the list does not offer (a window saved on a door) shows by its name, with why.
describe('a saved host that is not offered', () => {
  it('shows its name and says it cannot hold the element', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Dwelling', floorArea: 64, height: 2.8, volume: 179.2 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([
      { type: 'BuildingElementOpaque', name: 'Wall (S)', zoneId, area: 10, pitch: 90, width: 4, height: 2.5, base_height: 0, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }] },
      { type: 'BuildingElementOpaque', name: 'Front door', zoneId, is_external_door: true, parent_element: 'Wall (S)', area: 2, pitch: 90, width: 1, height: 2, base_height: 0, coordinates: [{ x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }] },
    ] as never);
    render(<GeometryStoreProvider store={store}>
      <ParentElementDropdown value="Front door" onChange={() => {}} elementType="BuildingElementTransparent" zoneId={zoneId} placeholder="Put on a wall" />
    </GeometryStoreProvider>);
    const list = screen.getByRole('combobox');
    expect(list).toHaveDisplayValue('Front door (it cannot hold this: choose another)');
  });
});
