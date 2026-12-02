// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import type { MissingElement } from '../../geometry/validation/types';
import { useMissingElements } from '../useMissingElements';

describe('useMissingElements', () => {
  it('follows every input the detection reads (here the storeys)', () => {
    const store = createGeometryStore();
    const none: MissingElement[] = [];
    const heating: MissingElement[] = [{ type: 'System', requiredBy: 'fhs', path: '/SpaceHeatSystem', message: 'Add heating.' }];
    store.setState({ detectMissingElements: () => (store.getState().floors.length > 0 ? heating : none) } as never);
    const wrapper = ({ children }: { children: ReactNode }) => <GeometryStoreProvider store={store}>{children}</GeometryStoreProvider>;
    const { result } = renderHook(() => useMissingElements(), { wrapper });
    expect(result.current).toEqual([]);
    act(() => store.setState({ floors: [{ id: 'f1', name: 'Ground', z: 0 }] as never }));
    expect(result.current).toEqual(heating);
  });

  it('keeps one list while nothing the detection reads changes', () => {
    const store = createGeometryStore();
    const first = store.getState().detectMissingElements();
    store.setState({ selectedElementIds: ['x'] });
    expect(store.getState().detectMissingElements()).toBe(first);
    store.setState({ floors: [{ id: 'f1', name: 'Ground', z: 0 }] as never });
    expect(store.getState().detectMissingElements()).not.toBe(first);
  });
});
