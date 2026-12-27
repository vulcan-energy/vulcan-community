// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The editor's store and its React hooks. The store itself (`geometryStoreCore`) imports no React, so a host with no
// React (the Node tools' address estimate) opens a model in it.
import {
  createContext,
  createElement,
  useContext,
  useState,
  type ReactNode,
} from 'react';
import { useStore } from 'zustand';
import type { GeometryState, GeometryStoreApi } from './geometryStoreCore';

export * from './geometryStoreCore';

const GeometryStoreContext = createContext<GeometryStoreApi | null>(null);

export interface GeometryStoreProviderProps {
  store: GeometryStoreApi;
  children?: ReactNode;
}

export function GeometryStoreProvider({ store, children }: GeometryStoreProviderProps) {
  const [initialStore] = useState(store);
  if (initialStore !== store) {
    throw new Error('GeometryStoreProvider store cannot change after mount');
  }

  return createElement(GeometryStoreContext.Provider, { value: store }, children);
}

/** Returns the nearest injected geometry store and rejects implicit global state. */
export const useGeometryStoreApi = (): GeometryStoreApi => {
  const store = useContext(GeometryStoreContext);
  if (!store) {
    throw new Error('useGeometryStoreApi must be used within a GeometryStoreProvider');
  }
  return store;
};

const selectWholeGeometryState = (state: GeometryState) => state;

function useGeometryStoreFromProvider(): GeometryState;
function useGeometryStoreFromProvider<Selected>(
  selector: (state: GeometryState) => Selected,
): Selected;
function useGeometryStoreFromProvider<Selected>(
  selector?: (state: GeometryState) => Selected,
): GeometryState | Selected {
  const store = useGeometryStoreApi();
  const resolvedSelector = (selector ?? selectWholeGeometryState) as (
    state: GeometryState,
  ) => GeometryState | Selected;
  return useStore(store, resolvedSelector);
}

/** Provider-only selector/no-selector hook shared by every editor host. */
export const useGeometryStore = useGeometryStoreFromProvider;
