// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useMemo } from 'react';
import type { RoofBasis } from '../lib/roofPart';
import { useGeometryStore, useGeometryStoreApi } from '../stores/geometryStore';

/**
 * The floors, north and settings a roof's fit and its fixes read (`RoofBasis`), as the store holds them now: a new object
 * only when one of them changes, so a memo of the fit keyed on it follows a change of target or Fabric tab row.
 */
export function useRoofBasis(): RoofBasis {
  const store = useGeometryStoreApi();
  const floors = useGeometryStore((s) => s.floors);
  const globalOrientationOffset = useGeometryStore((s) => s.globalOrientationOffset);
  const complianceSettings = useGeometryStore((s) => s.complianceSettings);
  const existing = useGeometryStore((s) => s.existingBuilding());
  return useMemo(() => ({
    floors, globalOrientationOffset, complianceSettings, existingBuilding: () => existing,
    // Read from the store: it follows the floors and the target, which this object changes with.
    floorsForZones: () => store.getState().floorsForZones(),
  }), [store, floors, globalOrientationOffset, complianceSettings, existing]);
}
