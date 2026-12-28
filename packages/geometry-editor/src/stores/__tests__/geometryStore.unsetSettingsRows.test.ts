// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';

describe('unsetSettingsRows', () => {
  it('keeps one list while nothing it reads changes, so its readers share one derivation', () => {
    const store = createGeometryStore();
    const first = store.getState().unsetSettingsRows();
    store.setState({ selectedElementIds: ['x'] });
    expect(store.getState().unsetSettingsRows()).toBe(first);
    store.setState({ floors: [{ id: 'f1', name: 'Ground', z: 0 }] as never });
    expect(store.getState().unsetSettingsRows()).not.toBe(first);
  });
});
